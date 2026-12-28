import type { SupportKind, SupportRequest } from "../../domain/entities/support-request.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type {
    ISupportRequestRepository,
    SupportRequestOwner,
    SupportRequestQuery,
} from "../../domain/repositories/support-request-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate } from "./paginate.js";

function byCreation(left: SupportRequest, right: SupportRequest): number {
    return left.createdAt.getTime() - right.createdAt.getTime() || (left.id < right.id ? -1 : 1);
}

export class InMemorySupportRequestRepository implements ISupportRequestRepository, SnapshotCapable {
    // La entidad es inmutable: guardar y entregar la misma instancia no permite alterar lo almacenado.
    private readonly store = new MemoryStore<SupportRequest>();

    insert(request: SupportRequest): Promise<void> {
        if (request.isOpen() && this.open(request.userId)) {
            return Promise.reject(new UniqueConstraintViolationError("there is already an open support request"));
        }
        this.store.set(request.id, request);
        return Promise.resolve();
    }

    save(request: SupportRequest): Promise<void> {
        if (this.store.get(request.id)) this.store.set(request.id, request);
        return Promise.resolve();
    }

    findById(id: string): Promise<SupportRequest | null> {
        return Promise.resolve(this.store.get(id.toLowerCase()) ?? null);
    }

    findOpenByUser(userId: string): Promise<SupportRequest | null> {
        return Promise.resolve(this.open(userId) ?? null);
    }

    listDue(now: Date, limit: number): Promise<SupportRequest[]> {
        const due = this.store
            .values()
            .filter((request) => request.isDue(now))
            .sort((a, b) => Number(a.nextAttemptAt) - Number(b.nextAttemptAt) || byCreation(a, b));
        return Promise.resolve(due.slice(0, limit));
    }

    search(query: SupportRequestQuery): Promise<Page<SupportRequest>> {
        const matching = this.store
            .values()
            .filter(
                (request) =>
                    (query.userId === undefined || request.userId === query.userId.toLowerCase()) &&
                    (query.status === undefined || request.status === query.status),
            )
            .sort((a, b) => byCreation(b, a));
        return Promise.resolve(paginate(matching, query));
    }

    createdSince(owner: SupportRequestOwner, kind: SupportKind, since: Date): Promise<Date[]> {
        const dates = this.store
            .values()
            .filter((request) =>
                "userId" in owner ? request.userId === owner.userId : request.requestedBy === owner.requestedBy,
            )
            .filter((request) => request.kind === kind && request.createdAt > since)
            .sort(byCreation)
            .map((request) => request.createdAt);
        return Promise.resolve(dates);
    }

    deleteByUser(userId: string): Promise<void> {
        const owner = userId.toLowerCase();
        for (const request of this.store.values()) if (request.userId === owner) this.store.remove(request.id);
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }

    private open(userId: string): SupportRequest | undefined {
        return this.store.values().find((request) => request.userId === userId && request.isOpen());
    }
}
