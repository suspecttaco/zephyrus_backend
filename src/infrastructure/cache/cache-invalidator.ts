import type { CacheStore } from "../../application/cache-store.js";
import type { TxScope } from "./tx-scope.js";

export class CacheInvalidator {
    constructor(
        private readonly store: CacheStore,
        private readonly tx: TxScope,
        private readonly tokenTtlMs: number,
        private readonly onError: () => void = () => undefined,
    ) {}

    async invalidate(scope: string): Promise<void> {
        const state = this.tx.current();
        if (state) {
            state.dirty.add(scope);
            return;
        }
        await this.bump(scope);
    }

    async bumpAll(scopes: Iterable<string>): Promise<void> {
        for (const scope of scopes) await this.bump(scope);
    }

    private async bump(scope: string): Promise<void> {
        try {
            await this.store.bump(scope, this.tokenTtlMs);
        } catch {
            this.onError();
        }
    }
}
