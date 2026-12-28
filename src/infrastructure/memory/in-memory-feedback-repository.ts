import type { Feedback } from "../../domain/entities/feedback.js";
import type { FeedbackSearchQuery, IFeedbackRepository } from "../../domain/repositories/feedback-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate } from "./paginate.js";

function byCreation(left: Feedback, right: Feedback): number {
    return left.createdAt.getTime() - right.createdAt.getTime() || (left.id < right.id ? -1 : 1);
}

export class InMemoryFeedbackRepository implements IFeedbackRepository, SnapshotCapable {
    // Feedback es inmutable: guardar y entregar la misma instancia no permite alterar lo almacenado.
    private readonly store = new MemoryStore<Feedback>();

    create(feedback: Feedback): Promise<void> {
        this.store.set(feedback.id, feedback);
        return Promise.resolve();
    }

    findById(id: string): Promise<Feedback | null> {
        return Promise.resolve(this.store.get(id.toLowerCase()) ?? null);
    }

    save(feedback: Feedback): Promise<void> {
        if (this.store.get(feedback.id)) this.store.set(feedback.id, feedback);
        return Promise.resolve();
    }

    search(query: FeedbackSearchQuery): Promise<Page<Feedback>> {
        const sign = query.order === "asc" ? 1 : -1;
        const matching = this.store
            .values()
            .filter(
                (feedback) =>
                    (query.status === undefined || feedback.status === query.status) &&
                    (query.type === undefined || feedback.type === query.type),
            )
            .sort((a, b) => sign * byCreation(a, b));
        return Promise.resolve(paginate(matching, query));
    }

    deleteByUser(userId: string): Promise<void> {
        const owner = userId.toLowerCase();
        for (const feedback of this.store.values()) if (feedback.userId === owner) this.store.remove(feedback.id);
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
