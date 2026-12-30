import { civilToIso, type CivilDate } from "../../domain/civil-date.js";
import type { RecurringPayment } from "../../domain/entities/recurring-payment.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type {
    ConfirmedOccurrence,
    IRecurringPaymentRepository,
    RecurringPaymentSearchQuery,
    RecurringPaymentSortField,
} from "../../domain/repositories/recurring-payment-repository.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { applyCategoryFilter } from "./personal-category-filter.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toMovement, toRecurringPayment, toRecurringPaymentRow } from "./row-mappers.js";
import { movementSchema, recurringPaymentSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

// COLLATE "C" para ordenar por punto de código, igual que el adaptador en memoria.
const SORT_COLUMNS: Readonly<Record<RecurringPaymentSortField, string>> = {
    name: 'p.name COLLATE "C"',
    amountInCents: "p.amount_cents",
    createdAt: "p.created_at",
    id: "p.id",
};

export class PostgresRecurringPaymentRepository extends PostgresRepository implements IRecurringPaymentRepository {
    findById(id: string): Promise<RecurringPayment | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(recurringPaymentSchema)
                .findOne({ where: { id: id.toLowerCase() } });
            return row ? toRecurringPayment(row) : null;
        });
    }

    findByIdForUpdate(id: string): Promise<RecurringPayment | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(recurringPaymentSchema)
                .createQueryBuilder("p")
                .setLock("pessimistic_write")
                .where("p.id = :id", { id: id.toLowerCase() })
                .getOne();
            return row ? toRecurringPayment(row) : null;
        });
    }

    search(query: RecurringPaymentSearchQuery): Promise<Page<RecurringPayment>> {
        if (!isUuid(query.userId)) return Promise.resolve({ items: [], total: 0 });
        if (query.accountId !== undefined && !isUuid(query.accountId)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(recurringPaymentSchema)
                .createQueryBuilder("p")
                .where("p.user_id = :userId", { userId: query.userId.toLowerCase() });
            if (query.accountId !== undefined) {
                builder.andWhere("p.account_id = :accountId", { accountId: query.accountId.toLowerCase() });
            }
            if (query.frequency !== undefined) {
                builder.andWhere("p.frequency = :frequency", { frequency: query.frequency });
            }
            if (query.category !== undefined) applyCategoryFilter(builder, "p", query.category);
            applyOrder(builder, SORT_COLUMNS[query.sortBy ?? "name"], "p.id", query.order ?? "asc");
            return pageWithTotal(builder, query, toRecurringPayment);
        });
    }

    findAllByUser(userId: string): Promise<RecurringPayment[]> {
        if (!isUuid(userId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(recurringPaymentSchema)
                .createQueryBuilder("p")
                .where("p.user_id = :userId", { userId: userId.toLowerCase() })
                .orderBy("p.created_at", "ASC")
                .addOrderBy("p.id", "ASC")
                .getMany();
            return rows.map(toRecurringPayment);
        });
    }

    countByUser(userId: string): Promise<number> {
        if (!isUuid(userId)) return Promise.resolve(0);
        return this.guard(() =>
            this.manager.getRepository(recurringPaymentSchema).count({ where: { user_id: userId.toLowerCase() } }),
        );
    }

    existsByAccount(accountId: string): Promise<boolean> {
        if (!isUuid(accountId)) return Promise.resolve(false);
        return this.guard(() =>
            this.manager.getRepository(recurringPaymentSchema).existsBy({ account_id: accountId.toLowerCase() }),
        );
    }

    findConfirmedOccurrences(
        paymentIds: readonly string[],
        from: CivilDate,
        toExclusive: CivilDate,
    ): Promise<ConfirmedOccurrence[]> {
        const ids = paymentIds.filter(isUuid).map((id) => id.toLowerCase());
        if (ids.length === 0) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(movementSchema)
                .createQueryBuilder("movement")
                .where("movement.recurring_payment_id = ANY(:ids)", { ids })
                .andWhere("movement.occurrence_date >= :from AND movement.occurrence_date < :to", {
                    from: civilToIso(from),
                    to: civilToIso(toExclusive),
                })
                .orderBy("movement.seq", "ASC")
                .getMany();
            return rows.flatMap((row) => {
                const movement = toMovement(row);
                if (movement.recurringPaymentId === null || movement.occurrenceDate === null) return [];
                return [{ paymentId: movement.recurringPaymentId, occurrenceDate: movement.occurrenceDate, movement }];
            });
        });
    }

    // Dueño y fecha de alta son inmutables: solo lo editable se reescribe.
    save(payment: RecurringPayment): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .createQueryBuilder()
                .insert()
                .into(recurringPaymentSchema)
                .values(toRecurringPaymentRow(payment))
                .orUpdate(
                    [
                        "account_id",
                        "name",
                        "amount_cents",
                        "frequency",
                        "pay_day",
                        "pay_month",
                        "start_date",
                        "category",
                        "categoria_propia_id",
                        "processing_days",
                        "updated_at",
                    ],
                    ["id"],
                )
                .updateEntity(false)
                .execute();
        });
    }

    delete(id: string): Promise<void> {
        if (!isUuid(id)) return Promise.resolve();
        return this.guard(async () => {
            const key = id.toLowerCase();
            await this.manager
                .getRepository(movementSchema)
                .update({ recurring_payment_id: key }, { recurring_payment_id: null, occurrence_date: null });
            await this.manager.getRepository(recurringPaymentSchema).delete({ id: key });
        });
    }

    deleteByUser(userId: string): Promise<void> {
        if (!isUuid(userId)) return Promise.resolve();
        return this.guard(async () => {
            const owned = await this.manager
                .getRepository(recurringPaymentSchema)
                .find({ where: { user_id: userId.toLowerCase() } });
            for (const row of owned) await this.delete(row.id);
        });
    }

    // El bloqueo es de transacción: se libera al confirmar o revertir la unidad de trabajo.
    lockOwner(userId: string): Promise<void> {
        return this.guard(async () => {
            await this.manager.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
                `pagos_recurrentes:${userId.toLowerCase()}`,
            ]);
        });
    }
}
