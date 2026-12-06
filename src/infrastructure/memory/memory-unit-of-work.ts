import { AsyncLocalStorage } from "node:async_hooks";
import { runAfterCommitHook, runAfterCommitHooks } from "../../application/unit-of-work.js";
import type { UnitOfWork } from "../../application/unit-of-work.js";
import type { SnapshotCapable } from "./memory-store.js";

export class MemoryUnitOfWork implements UnitOfWork {
    private readonly active = new AsyncLocalStorage<{ hooks: (() => void)[] }>();

    private queue: Promise<void> = Promise.resolve();

    constructor(private readonly stores: SnapshotCapable[]) {}

    afterCommit(hook: () => void): void {
        const transaction = this.active.getStore();
        if (transaction) transaction.hooks.push(hook);
        else runAfterCommitHook(hook);
    }

    async run<T>(operation: () => Promise<T>): Promise<T> {
        if (this.active.getStore()) {
            return operation();
        }

        // Una transacción a la vez, como el bloqueo de filas de PostgreSQL: sin esto dos operaciones
        // concurrentes se intercalan en cada await y comparten un único snapshot.
        const previous = this.queue;
        let release!: () => void;
        this.queue = new Promise<void>((resolve) => {
            release = resolve;
        });
        await previous;

        const transaction = { hooks: [] as (() => void)[] };
        try {
            for (const store of this.stores) {
                store.snapshot();
            }
            const result = await this.active.run(transaction, operation);
            for (const store of this.stores) {
                store.commit?.();
            }
            runAfterCommitHooks(transaction.hooks);
            return result;
        } catch (error) {
            for (const store of this.stores) {
                store.rollback();
            }
            throw error;
        } finally {
            release();
        }
    }
}
