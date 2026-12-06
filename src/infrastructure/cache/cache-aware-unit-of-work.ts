import { runAfterCommitHook } from "../../application/unit-of-work.js";
import type { UnitOfWork } from "../../application/unit-of-work.js";
import type { CacheInvalidator } from "./cache-invalidator.js";
import type { TxScope } from "./tx-scope.js";

export class CacheAwareUnitOfWork implements UnitOfWork {
    constructor(
        private readonly inner: UnitOfWork,
        private readonly tx: TxScope,
        private readonly invalidator: CacheInvalidator,
    ) {}

    afterCommit(hook: () => void): void {
        if (this.inner.afterCommit) this.inner.afterCommit(hook);
        else runAfterCommitHook(hook);
    }

    async run<T>(operation: () => Promise<T>): Promise<T> {
        if (this.tx.current()) return this.inner.run(operation);
        const state = { dirty: new Set<string>() };
        try {
            return await this.inner.run(() => this.tx.run(state, operation));
        } finally {
            // Tras confirmar o revertir: un rollback invalida de más, nunca de menos.
            await this.invalidator.bumpAll(state.dirty);
        }
    }
}
