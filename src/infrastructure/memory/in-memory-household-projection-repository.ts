import { aggregateRows } from "../../domain/household-summary.js";
import type {
    HouseholdSummary,
    IHouseholdProjectionRepository,
    ProjectedExpense,
    ProjectedSettlement,
    SummaryFilter,
} from "../../domain/repositories/household-projection-repository.js";
import type { SnapshotCapable } from "./memory-store.js";

interface Versioned<T> {
    state: T;
    lastSequence: number;
}

interface Saved {
    expenses: Map<string, Versioned<ProjectedExpense>>;
    settlements: Map<string, Versioned<ProjectedSettlement>>;
    checkpoint: number;
}

export class InMemoryHouseholdProjectionRepository implements IHouseholdProjectionRepository, SnapshotCapable {
    private expenses = new Map<string, Versioned<ProjectedExpense>>();
    private settlements = new Map<string, Versioned<ProjectedSettlement>>();
    private position = 0;
    private saved: Saved | null = null;
    // Estado confirmado que ven los lectores mientras una transacción (p. ej. una reconstrucción) lo está reescribiendo.
    private committedView: Saved | null = null;

    checkpoint(): Promise<number> {
        return Promise.resolve(this.committedView?.checkpoint ?? this.position);
    }

    // La cola de MemoryUnitOfWork ya serializa las transacciones: no hay otra exclusión que tomar.
    lockCheckpoint(): Promise<number> {
        return Promise.resolve(this.position);
    }

    advanceCheckpoint(sequence: number): Promise<void> {
        if (sequence > this.position) this.position = sequence;
        return Promise.resolve();
    }

    upsertExpense(state: ProjectedExpense, sequence: number): Promise<void> {
        const current = this.expenses.get(state.id);
        if (!current || current.lastSequence < sequence) {
            this.expenses.set(state.id, { state: { ...state }, lastSequence: sequence });
        }
        return Promise.resolve();
    }

    upsertSettlement(state: ProjectedSettlement, sequence: number): Promise<void> {
        const current = this.settlements.get(state.id);
        if (!current || current.lastSequence < sequence) {
            this.settlements.set(state.id, { state: { ...state }, lastSequence: sequence });
        }
        return Promise.resolve();
    }

    summarize(groupId: string, filter: SummaryFilter): Promise<HouseholdSummary> {
        const view = this.committedView ?? { expenses: this.expenses, settlements: this.settlements };
        const expenses = [...view.expenses.values()]
            .map((entry) => entry.state)
            .filter(
                (state) =>
                    state.groupId === groupId &&
                    !state.deleted &&
                    (filter.from === undefined || state.date >= filter.from) &&
                    (filter.to === undefined || state.date < filter.to),
            );
        const settlements = [...view.settlements.values()]
            .map((entry) => entry.state)
            .filter((state) => state.groupId === groupId && !state.deleted);
        return Promise.resolve(aggregateRows(expenses, settlements));
    }

    reset(): Promise<void> {
        this.expenses = new Map();
        this.settlements = new Map();
        this.position = 0;
        return Promise.resolve();
    }

    snapshot(): void {
        this.saved = {
            expenses: new Map(this.expenses),
            settlements: new Map(this.settlements),
            checkpoint: this.position,
        };
        this.committedView = this.saved;
    }

    commit(): void {
        this.committedView = null;
    }

    rollback(): void {
        if (this.saved) {
            this.expenses = this.saved.expenses;
            this.settlements = this.saved.settlements;
            this.position = this.saved.checkpoint;
            this.saved = null;
        }
        this.committedView = null;
    }
}
