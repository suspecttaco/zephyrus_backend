import { AsyncLocalStorage } from "node:async_hooks";
import { log } from "../../application/logging/logger.js";
import type { DataSource, QueryRunner } from "typeorm";
import { runAfterCommitHook, runAfterCommitHooks } from "../../application/unit-of-work.js";
import type { UnitOfWork } from "../../application/unit-of-work.js";
import { SerializationFailureError, TransactionRetriesExhaustedError } from "../../domain/errors.js";
import { translatePersistenceError } from "./postgres-error-translator.js";
import type { TransactionContext } from "./transaction-context.js";

export type IsolationLevel = NonNullable<Parameters<QueryRunner["startTransaction"]>[0]>;

export interface PostgresUnitOfWorkOptions {
    isolationLevel?: IsolationLevel;
    maxAttempts?: number;
    baseDelayMs?: number;
    sleep?: (ms: number) => Promise<void>;
    random?: () => number;
}

function sqlStateOf(error: SerializationFailureError): string | undefined {
    const cause = error.cause;
    if (typeof cause === "object" && cause !== null && "sqlState" in cause) {
        const value = cause.sqlState;
        return typeof value === "string" ? value : undefined;
    }
    return undefined;
}

export class PostgresUnitOfWork implements UnitOfWork {
    private readonly isolationLevel: IsolationLevel;
    private readonly maxAttempts: number;
    private readonly baseDelayMs: number;
    private readonly sleep: (ms: number) => Promise<void>;
    private readonly random: () => number;
    private readonly attemptHooks = new AsyncLocalStorage<(() => void)[]>();

    constructor(
        private readonly dataSource: DataSource,
        private readonly context: TransactionContext,
        options: PostgresUnitOfWorkOptions = {},
    ) {
        this.isolationLevel = options.isolationLevel ?? "READ COMMITTED";
        this.maxAttempts = options.maxAttempts ?? 3;
        this.baseDelayMs = options.baseDelayMs ?? 10;
        this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
        this.random = options.random ?? Math.random;
    }

    afterCommit(hook: () => void): void {
        const hooks = this.attemptHooks.getStore();
        if (hooks) hooks.push(hook);
        else runAfterCommitHook(hook);
    }

    async run<T>(operation: () => Promise<T>): Promise<T> {
        if (this.context.active) {
            return operation();
        }

        for (let attempt = 1; ; attempt++) {
            try {
                return await this.runOnce(operation);
            } catch (error) {
                if (!(error instanceof SerializationFailureError)) throw error;
                if (attempt >= this.maxAttempts) {
                    throw new TransactionRetriesExhaustedError(attempt, sqlStateOf(error));
                }
                log.warn("transaction_retry", { attempt });
                await this.sleep(this.baseDelayMs * 2 ** (attempt - 1) + this.random() * this.baseDelayMs);
            }
        }
    }

    private async runOnce<T>(operation: () => Promise<T>): Promise<T> {
        const queryRunner = this.dataSource.createQueryRunner();
        try {
            try {
                await queryRunner.connect();
                await queryRunner.startTransaction(this.isolationLevel);
            } catch (error) {
                throw translatePersistenceError(error);
            }

            const hooks: (() => void)[] = [];
            try {
                const result = await this.attemptHooks.run(hooks, () =>
                    this.context.runWith(queryRunner.manager, operation),
                );
                await queryRunner.commitTransaction();
                runAfterCommitHooks(hooks);
                return result;
            } catch (error) {
                if (queryRunner.isTransactionActive) {
                    try {
                        await queryRunner.rollbackTransaction();
                    } catch {
                        log.error("rollback_failed");
                    }
                }
                throw translatePersistenceError(error);
            }
        } finally {
            await queryRunner.release();
        }
    }
}
