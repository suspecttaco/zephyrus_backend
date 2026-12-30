import { compareCivil } from "../../domain/recurring-schedule.js";
import type { CivilDate } from "../../domain/civil-date.js";
import type { Movement } from "../../domain/entities/movement.js";
import type { RecurringPayment } from "../../domain/entities/recurring-payment.js";
import type { IMovementRepository } from "../../domain/repositories/movement-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type {
    ConfirmedOccurrence,
    IRecurringPaymentRepository,
    RecurringPaymentSearchQuery,
    RecurringPaymentSortField,
} from "../../domain/repositories/recurring-payment-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<Record<RecurringPaymentSortField, (payment: RecurringPayment) => string | number>> = {
    name: (payment) => payment.name,
    amountInCents: (payment) => payment.amount.amountInCents,
    createdAt: (payment) => payment.createdAt.getTime(),
    id: (payment) => payment.id,
};

export class InMemoryRecurringPaymentRepository implements IRecurringPaymentRepository, SnapshotCapable {
    // RecurringPayment es inmutable: guardar y entregar la misma instancia no permite alterar lo almacenado.
    private readonly store = new MemoryStore<RecurringPayment>();

    // Los movimientos viven en su propio repositorio: el vínculo se lee y se desvincula a través de él.
    constructor(private readonly movements: IMovementRepository) {}

    existsWithCategory(categoryId: string): Promise<boolean> {
        return Promise.resolve(this.store.values().some((payment) => payment.category === categoryId));
    }

    findById(id: string): Promise<RecurringPayment | null> {
        return Promise.resolve(this.store.get(id.toLowerCase()) ?? null);
    }

    // La exclusión la da MemoryUnitOfWork, que ejecuta una transacción a la vez.
    findByIdForUpdate(id: string): Promise<RecurringPayment | null> {
        return this.findById(id);
    }

    search(query: RecurringPaymentSearchQuery): Promise<Page<RecurringPayment>> {
        const owner = query.userId.toLowerCase();
        const matching = this.store
            .values()
            .filter((payment) => {
                if (payment.userId !== owner) return false;
                if (query.accountId !== undefined && payment.accountId !== query.accountId.toLowerCase()) return false;
                if (query.frequency !== undefined && payment.frequency !== query.frequency) return false;
                if (query.category !== undefined && payment.category !== query.category) return false;
                return true;
            })
            // El desempate por id sigue la dirección del orden, como el segundo criterio de PostgreSQL.
            .sort((a, b) => (a.id < b.id ? -1 : 1));
        const sorted = sortedBy(matching, SORT_KEYS[query.sortBy ?? "name"], query.order ?? "asc");
        return Promise.resolve(paginate(sorted, query));
    }

    findAllByUser(userId: string): Promise<RecurringPayment[]> {
        const owner = userId.toLowerCase();
        return Promise.resolve(this.store.values().filter((payment) => payment.userId === owner));
    }

    countByUser(userId: string): Promise<number> {
        return this.findAllByUser(userId).then((payments) => payments.length);
    }

    existsByAccount(accountId: string): Promise<boolean> {
        const wanted = accountId.toLowerCase();
        return Promise.resolve(this.store.values().some((payment) => payment.accountId === wanted));
    }

    async findConfirmedOccurrences(
        paymentIds: readonly string[],
        from: CivilDate,
        toExclusive: CivilDate,
    ): Promise<ConfirmedOccurrence[]> {
        const wanted = new Set(paymentIds.map((id) => id.toLowerCase()));
        const found: ConfirmedOccurrence[] = [];
        for (const payment of this.store.values()) {
            if (!wanted.has(payment.id)) continue;
            for (const movement of await this.linkedMovements(payment.id)) {
                const occurrenceDate = movement.occurrenceDate;
                if (occurrenceDate === null) continue;
                if (compareCivil(occurrenceDate, from) < 0 || compareCivil(occurrenceDate, toExclusive) >= 0) continue;
                found.push({ paymentId: payment.id, occurrenceDate, movement });
            }
        }
        return found;
    }

    save(payment: RecurringPayment): Promise<void> {
        this.store.set(payment.id, payment);
        return Promise.resolve();
    }

    async delete(id: string): Promise<void> {
        const key = id.toLowerCase();
        for (const movement of await this.linkedMovements(key)) {
            await this.movements.save(movement.withoutRecurringLink());
        }
        this.store.remove(key);
    }

    async deleteByUser(userId: string): Promise<void> {
        for (const payment of await this.findAllByUser(userId)) await this.delete(payment.id);
    }

    lockOwner(): Promise<void> {
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }

    private async linkedMovements(paymentId: string): Promise<Movement[]> {
        return this.movements.findByRecurringPayment(paymentId);
    }
}
