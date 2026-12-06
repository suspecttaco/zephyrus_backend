import type { SettlementPayment } from "../../domain/entities/settlement-payment.js";
import type { Page, ReadOptions } from "../../domain/repositories/pagination.js";
import type { ISettlementRepository, SettlementSearchQuery } from "../../domain/repositories/settlement-repository.js";
import type { CacheInvalidator } from "./cache-invalidator.js";
import type { CachedReader } from "./cached-reader.js";
import { settlementPageCodec } from "./entity-codecs.js";
import { groupScope } from "./scopes.js";

export class CachedSettlementRepository implements ISettlementRepository {
    constructor(
        private readonly inner: ISettlementRepository,
        private readonly reader: CachedReader,
        private readonly invalidator: CacheInvalidator,
        private readonly ttlMs: number,
    ) {}

    findById(id: string, options?: ReadOptions): Promise<SettlementPayment | null> {
        return this.inner.findById(id, options);
    }

    search(query: SettlementSearchQuery): Promise<Page<SettlementPayment>> {
        return this.reader.read({
            entity: "settlement",
            scope: query.includeDeleted === true ? undefined : groupScope("set", query.groupId),
            query,
            ttlMs: this.ttlMs,
            codec: settlementPageCodec,
            load: () => this.inner.search(query),
        });
    }

    findVerifiedByGroup(groupId: string): Promise<SettlementPayment[]> {
        return this.inner.findVerifiedByGroup(groupId);
    }

    async save(settlement: SettlementPayment): Promise<void> {
        await this.inner.save(settlement);
        await this.invalidator.invalidate(`set:${settlement.groupId}`);
    }

    async softDelete(id: string, at: Date): Promise<boolean> {
        const current = await this.inner.findById(id, { includeDeleted: true });
        const deleted = await this.inner.softDelete(id, at);
        if (deleted && current) await this.invalidator.invalidate(`set:${current.groupId}`);
        return deleted;
    }
}
