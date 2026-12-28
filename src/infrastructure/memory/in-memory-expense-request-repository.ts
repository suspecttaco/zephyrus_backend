import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type {
    ExpenseRequest,
    IExpenseRequestRepository,
} from "../../domain/repositories/expense-request-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import type { RetentionSource } from "./retention-source.js";

export class InMemoryExpenseRequestRepository implements IExpenseRequestRepository, SnapshotCapable {
    private readonly store = new MemoryStore<ExpenseRequest>();

    readonly retention: RetentionSource<ExpenseRequest> = {
        rows: () => this.store.values(),
        remove: (rows) => {
            for (const row of rows) this.store.remove(idOf(row.userId, row.key));
        },
    };

    find(userId: string, key: string): Promise<ExpenseRequest | null> {
        return Promise.resolve(this.store.get(idOf(userId, key)) ?? null);
    }

    save(request: ExpenseRequest): Promise<void> {
        const id = idOf(request.userId, request.key);
        if (this.store.get(id)) {
            return Promise.reject(new UniqueConstraintViolationError("unique constraint violated"));
        }
        this.store.set(id, { ...request });
        return Promise.resolve();
    }

    deleteByUser(userId: string): Promise<void> {
        const id = userId.toLowerCase();
        for (const request of this.store.values()) {
            if (request.userId.toLowerCase() === id) this.store.remove(idOf(request.userId, request.key));
        }
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}

function idOf(userId: string, key: string): string {
    return `${userId.toLowerCase()} ${key}`;
}
