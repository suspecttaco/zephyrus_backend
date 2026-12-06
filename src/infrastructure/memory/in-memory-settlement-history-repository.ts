import type { SettlementTransition } from "../../domain/entities/settlement-transition.js";
import type { ISettlementHistoryRepository } from "../../domain/repositories/settlement-history-repository.js";
import type { SnapshotCapable } from "./memory-store.js";

export class InMemorySettlementHistoryRepository implements ISettlementHistoryRepository, SnapshotCapable {
    private entries: SettlementTransition[] = [];
    private saved: SettlementTransition[] | null = null;

    append(entry: SettlementTransition): Promise<void> {
        this.entries.push(entry);
        return Promise.resolve();
    }

    findBySettlement(settlementId: string): Promise<SettlementTransition[]> {
        const wanted = settlementId.toLowerCase();
        const matching = this.entries
            .map((entry, index) => ({ entry, index }))
            .filter(({ entry }) => entry.settlementId === wanted)
            .sort(
                (left, right) =>
                    left.entry.createdAt.getTime() - right.entry.createdAt.getTime() || left.index - right.index,
            );
        return Promise.resolve(matching.map(({ entry }) => entry));
    }

    findById(id: string): Promise<SettlementTransition | null> {
        const wanted = id.toLowerCase();
        return Promise.resolve(this.entries.find((entry) => entry.id.toLowerCase() === wanted) ?? null);
    }

    findCreatedBetween(after: Date, before: Date): Promise<SettlementTransition[]> {
        const matching = this.entries
            .map((entry, index) => ({ entry, index }))
            .filter(({ entry }) => entry.createdAt >= after && entry.createdAt < before)
            .sort(
                (left, right) =>
                    left.entry.createdAt.getTime() - right.entry.createdAt.getTime() || left.index - right.index,
            );
        return Promise.resolve(matching.map(({ entry }) => entry));
    }

    snapshot(): void {
        this.saved = [...this.entries];
    }

    rollback(): void {
        if (this.saved) {
            this.entries = this.saved;
            this.saved = null;
        }
    }
}
