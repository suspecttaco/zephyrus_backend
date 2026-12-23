import type { CacheOutcomeRecorder } from "../../application/cache-outcome.js";
import type { CacheStore } from "../../application/cache-store.js";
import { buildKey, queryDigest, type CacheEntity } from "./cache-key.js";
import { originOfKey, type CacheCounters } from "./cache-stats.js";
import type { Codec } from "./entity-codecs.js";
import type { TxScope } from "./tx-scope.js";

export interface CachedReaderDeps {
    store: CacheStore;
    tx: TxScope;
    counters: CacheCounters;
    outcomes: CacheOutcomeRecorder;
    maxEntryBytes: number;
    tokenTtlMs: number;
}

export interface ReadRequest<T> {
    entity: CacheEntity;
    scope: string | undefined;
    query: object;
    ttlMs: number;
    codec: Codec<T>;
    load: () => Promise<T>;
    // Dato que acompaña a un listado: no marca la respuesta ni cuenta en la tasa de aciertos, que describen el listado.
    auxiliary?: boolean;
}

export class CachedReader {
    private readonly inflight = new Map<string, Promise<string>>();

    constructor(private readonly deps: CachedReaderDeps) {}

    async read<T>(request: ReadRequest<T>): Promise<T> {
        const { store } = this.deps;
        const { scope, codec } = request;
        const counters = request.auxiliary ? undefined : this.deps.counters;
        const outcomes = request.auxiliary ? undefined : this.deps.outcomes;
        const inTransaction = this.deps.tx.current();
        // Las guardas de negocio dentro de una transacción no son listados: no deben marcar la respuesta.
        const bypass = (): Promise<T> => {
            if (counters) counters.bypass += 1;
            if (!inTransaction) outcomes?.record("BYPASS");
            return request.load();
        };

        if (scope === undefined || inTransaction) return bypass();
        let digest: string;
        try {
            digest = queryDigest(request.query);
        } catch {
            this.deps.counters.errors += 1;
            return bypass();
        }

        let token: string;
        try {
            token = await store.token(scope, this.deps.tokenTtlMs);
        } catch {
            this.deps.counters.errors += 1;
            return bypass();
        }
        const key = buildKey(request.entity, scope, token, digest);

        const cached = await this.lookup(key);
        if (cached !== undefined) {
            try {
                const value = codec.decode(cached);
                if (counters) {
                    counters.hits += 1;
                    counters[originOfKey(key)].hits += 1;
                }
                outcomes?.record("HIT");
                return value;
            } catch {
                this.deps.counters.errors += 1;
            }
        }

        if (counters) {
            counters.misses += 1;
            counters[originOfKey(key)].misses += 1;
        }
        outcomes?.record("MISS");
        return codec.decode(await this.shared(key, { ...request, scope }, token));
    }

    private async lookup(key: string): Promise<string | undefined> {
        try {
            return await this.deps.store.get(key);
        } catch {
            this.deps.counters.errors += 1;
            return undefined;
        }
    }

    // Una sola consulta por miss concurrente; cada llamador decodifica su propia copia para no compartir instancias mutables.
    private shared<T>(key: string, request: ReadRequest<T> & { scope: string }, token: string): Promise<string> {
        const existing = this.inflight.get(key);
        if (existing) return existing;
        const flight = (async () => {
            const raw = request.codec.encode(await request.load());
            if (Buffer.byteLength(raw) <= this.deps.maxEntryBytes) {
                try {
                    await this.deps.store.put(key, raw, request.ttlMs, { scope: request.scope, token });
                } catch {
                    this.deps.counters.errors += 1;
                }
            }
            return raw;
        })().finally(() => {
            this.inflight.delete(key);
        });
        this.inflight.set(key, flight);
        return flight;
    }
}
