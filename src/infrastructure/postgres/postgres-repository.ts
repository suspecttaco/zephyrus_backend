import type { EntityManager } from "typeorm";
import { translatePersistenceError } from "./postgres-error-translator.js";
import type { TransactionContext } from "./transaction-context.js";

export abstract class PostgresRepository {
    constructor(private readonly context: TransactionContext) {}

    protected get manager(): EntityManager {
        return this.context.manager;
    }

    protected async guard<T>(operation: () => Promise<T>): Promise<T> {
        try {
            return await operation();
        } catch (error) {
            throw translatePersistenceError(error);
        }
    }
}
