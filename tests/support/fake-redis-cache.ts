import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import {
    BUMP_SCRIPT,
    EPOCH_SCRIPT,
    GET_SCRIPT,
    PUT_SCRIPT,
    TOKEN_SCRIPT,
} from "../../src/infrastructure/cache/redis-cache-store.js";

interface Entry {
    value: string;
    expiresAt: number | null;
}

export class FakeRedisCache implements Pick<RedisConnection, "eval" | "state"> {
    readonly entries = new Map<string, Entry>();
    readonly sets: { key: string; px: number | undefined }[] = [];
    readonly scripts: string[] = [];
    now = 0;
    attempts = 0;
    up = true;
    failure: Error | undefined;
    reply: unknown;

    state(): "up" | "down" {
        return this.up ? "up" : "down";
    }

    advance(ms: number): void {
        this.now += ms;
    }

    keys(): string[] {
        return [...this.entries.keys()].filter((key) => this.read(key) !== undefined);
    }

    pttl(key: string): number {
        const entry = this.entries.get(key);
        if (entry?.expiresAt === null || entry === undefined) return -1;
        return entry.expiresAt - this.now;
    }

    eval(script: string, _numKeys: number, ...args: (string | number)[]): Promise<unknown> {
        this.attempts += 1;
        if (!this.up) return Promise.reject(new Error("redis not ready"));
        if (this.failure) return Promise.reject(this.failure);
        try {
            const result = this.run(script, args.map(String));
            return Promise.resolve(this.reply === undefined ? result : this.reply);
        } catch (error) {
            return Promise.reject(error instanceof Error ? error : new Error("fake redis failure"));
        }
    }

    private read(key: string): string | undefined {
        const entry = this.entries.get(key);
        if (entry === undefined) return undefined;
        if (entry.expiresAt !== null && entry.expiresAt <= this.now) {
            this.entries.delete(key);
            return undefined;
        }
        return entry.value;
    }

    private set(key: string, value: string, px: number | undefined): void {
        this.sets.push({ key, px });
        this.entries.set(key, { value, expiresAt: px === undefined ? null : this.now + px });
    }

    private expire(key: string, px: number): void {
        const entry = this.entries.get(key);
        if (entry) entry.expiresAt = this.now + px;
    }

    private run(script: string, a: string[]): unknown {
        switch (script) {
            case TOKEN_SCRIPT: {
                const [ver, epoch, ttl, candidate] = a;
                let e = this.read(epoch);
                if (e === undefined) {
                    this.set(epoch, candidate, Number(ttl));
                    e = candidate;
                }
                let v = this.read(ver);
                if (v === undefined) {
                    this.set(ver, candidate, Number(ttl));
                    v = candidate;
                } else {
                    this.expire(ver, Number(ttl));
                }
                this.expire(epoch, Number(ttl));
                this.scripts.push("token");
                return `${e}:${v}`;
            }
            case PUT_SCRIPT: {
                const [data, ver, epoch, token, value, ttl] = a;
                this.scripts.push("put");
                if (`${this.read(epoch) ?? ""}:${this.read(ver) ?? ""}` !== token) return 0;
                this.set(data, value, Number(ttl));
                return 1;
            }
            case GET_SCRIPT:
                this.scripts.push("get");
                return this.read(a[0]) ?? null;
            case BUMP_SCRIPT:
            case EPOCH_SCRIPT:
                this.scripts.push("bump");
                this.set(a[0], a[2], Number(a[1]));
                return 1;
            default:
                throw new Error("unexpected script");
        }
    }
}
