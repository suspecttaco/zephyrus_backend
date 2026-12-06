import { AsyncLocalStorage } from "node:async_hooks";
import type { DataSource, EntityManager } from "typeorm";

export class TransactionContext {
    private readonly storage = new AsyncLocalStorage<EntityManager>();

    constructor(private readonly dataSource: DataSource) {}

    get manager(): EntityManager {
        return this.storage.getStore() ?? this.dataSource.manager;
    }

    get active(): boolean {
        return this.storage.getStore() !== undefined;
    }

    runWith<T>(manager: EntityManager, operation: () => Promise<T>): Promise<T> {
        return this.storage.run(manager, operation);
    }
}
