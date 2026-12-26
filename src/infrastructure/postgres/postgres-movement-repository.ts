import { In, IsNull, Not } from "typeorm";
import type { Movement } from "../../domain/entities/movement.js";
import { MovementType } from "../../domain/enums.js";
import type {
    IMovementRepository,
    IncomingTransferSearchQuery,
    MovementListFilter,
    MovementSearchQuery,
    MovementSortField,
    MovementTotals,
    MovementsByAccountsQuery,
} from "../../domain/repositories/movement-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { ACCENT_MARKS_PATTERN, stripAccents } from "../../domain/search-text.js";
import type { SelectQueryBuilder } from "typeorm";
import { containsPattern } from "./like.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toMovement, toMovementRow } from "./row-mappers.js";
import { toSafeInteger } from "./safe-integer.js";
import { movementSchema, type MovementRow } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Record<MovementSortField, string> = {
    id: "movement.id",
    date: "movement.date",
    amountInCents: "movement.amount_cents",
    createdAt: "movement.created_at",
};

function applyFilter(builder: SelectQueryBuilder<MovementRow>, filter: MovementListFilter): void {
    if (filter.type !== undefined) builder.andWhere("movement.type = :type", { type: filter.type });
    if (filter.category !== undefined) builder.andWhere("movement.category = :category", { category: filter.category });
    if (filter.from !== undefined) builder.andWhere("movement.date >= :from", { from: filter.from });
    if (filter.to !== undefined) builder.andWhere("movement.date < :to", { to: filter.to });
    if (filter.q !== undefined) applyTextFilter(builder, filter.q);
}

// Mismo plegado que stripAccents, para que ambos adaptadores coincidan.
const FOLDED_DESCRIPTION = `normalize(regexp_replace(normalize(movement.description, NFD), '${ACCENT_MARKS_PATTERN}', '', 'g'), NFC)`;

function applyTextFilter(builder: SelectQueryBuilder<MovementRow>, q: string): void {
    const needle = stripAccents(q);
    if (needle === "") {
        builder.andWhere("FALSE");
        return;
    }
    // `q` viaja siempre como parámetro enlazado y con los comodines escapados.
    builder.andWhere(`${FOLDED_DESCRIPTION} ILIKE :q ESCAPE '\\'`, { q: containsPattern(needle) });
}

const TOTALS_SELECT: readonly (readonly [string, string])[] = [
    ["income", `COALESCE(SUM(movement.amount_cents) FILTER (WHERE movement.type = '${MovementType.INCOME}'), 0)`],
    ["expense", `COALESCE(SUM(movement.amount_cents) FILTER (WHERE movement.type = '${MovementType.EXPENSE}'), 0)`],
    ["transfer", `COALESCE(SUM(movement.amount_cents) FILTER (WHERE movement.type = '${MovementType.TRANSFER}'), 0)`],
    ["income_count", `COUNT(*) FILTER (WHERE movement.type = '${MovementType.INCOME}')`],
    ["expense_count", `COUNT(*) FILTER (WHERE movement.type = '${MovementType.EXPENSE}')`],
    ["transfer_count", `COUNT(*) FILTER (WHERE movement.type = '${MovementType.TRANSFER}')`],
];

function emptyTotals(): MovementTotals {
    return {
        incomeInCents: 0,
        expenseInCents: 0,
        transferInCents: 0,
        incomeCount: 0,
        expenseCount: 0,
        transferCount: 0,
    };
}

export class PostgresMovementRepository extends PostgresRepository implements IMovementRepository {
    findById(id: string): Promise<Movement | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager.getRepository(movementSchema).findOne({ where: { id } });
            return row ? toMovement(row) : null;
        });
    }

    findByAccount(accountId: string): Promise<Movement[]> {
        if (!isUuid(accountId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(movementSchema)
                .createQueryBuilder("movement")
                .where("movement.account_id = :accountId OR movement.destination_account_id = :accountId", {
                    accountId,
                })
                .orderBy("movement.seq", "ASC")
                .getMany();
            return rows.map(toMovement);
        });
    }

    search(accountId: string, query: MovementSearchQuery): Promise<Page<Movement>> {
        if (!isUuid(accountId)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(movementSchema)
                .createQueryBuilder("movement")
                .where("(movement.account_id = :accountId OR movement.destination_account_id = :accountId)", {
                    accountId,
                });
            applyFilter(builder, query);
            const ordered = applyOrder(
                builder,
                SORT_COLUMNS[query.sortBy ?? "date"],
                "movement.seq",
                query.order ?? "desc",
            );
            return pageWithTotal(ordered, query, toMovement);
        });
    }

    searchByAccounts(accountIds: readonly string[], query: MovementsByAccountsQuery): Promise<Page<Movement>> {
        const ids = accountIds.filter(isUuid);
        if (ids.length === 0) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.inAccounts(ids);
            applyFilter(builder, query);
            const ordered = applyOrder(
                builder,
                SORT_COLUMNS[query.sortBy ?? "date"],
                "movement.seq",
                query.order ?? "desc",
            );
            return pageWithTotal(ordered, query, toMovement);
        });
    }

    totals(accountIds: readonly string[], filter: MovementListFilter): Promise<MovementTotals> {
        const ids = accountIds.filter(isUuid);
        if (ids.length === 0) return Promise.resolve(emptyTotals());
        return this.guard(async () => {
            const builder = this.inAccounts(ids);
            applyFilter(builder, filter);
            const [[firstAlias, firstExpression], ...rest] = TOTALS_SELECT;
            builder.select(firstExpression, firstAlias);
            for (const [alias, expression] of rest) builder.addSelect(expression, alias);
            const row = await builder.getRawOne<Record<string, string | null>>();
            return {
                incomeInCents: toSafeInteger(row?.income),
                expenseInCents: toSafeInteger(row?.expense),
                transferInCents: toSafeInteger(row?.transfer),
                incomeCount: toSafeInteger(row?.income_count),
                expenseCount: toSafeInteger(row?.expense_count),
                transferCount: toSafeInteger(row?.transfer_count),
            };
        });
    }

    findByAccountsInBand(
        accountIds: readonly string[],
        from: Date,
        toExclusive: Date,
        limit: number,
    ): Promise<Movement[]> {
        const ids = accountIds.filter(isUuid);
        if (ids.length === 0 || limit < 1) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.inAccounts(ids)
                .andWhere("movement.date >= :from AND movement.date < :to", { from, to: toExclusive })
                .orderBy("movement.date", "ASC")
                .addOrderBy("movement.seq", "ASC")
                .limit(limit)
                .getMany();
            return rows.map(toMovement);
        });
    }

    private inAccounts(ids: readonly string[]): SelectQueryBuilder<MovementRow> {
        return this.manager
            .getRepository(movementSchema)
            .createQueryBuilder("movement")
            .where("(movement.account_id = ANY(:ids) OR movement.destination_account_id = ANY(:ids))", {
                ids: ids.map((id) => id.toLowerCase()),
            });
    }

    searchIncomingTransfers(accountId: string, query: IncomingTransferSearchQuery): Promise<Page<Movement>> {
        if (!isUuid(accountId)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(movementSchema)
                .createQueryBuilder("movement")
                .where("movement.destination_account_id = :accountId", { accountId })
                .andWhere("movement.type = :type", { type: MovementType.TRANSFER });
            if (query.from !== undefined) builder.andWhere("movement.date >= :from", { from: query.from });
            if (query.to !== undefined) builder.andWhere("movement.date < :to", { to: query.to });
            const ordered = applyOrder(
                builder,
                SORT_COLUMNS[query.sortBy ?? "date"],
                "movement.seq",
                query.order ?? "desc",
            );
            return pageWithTotal(ordered, query, toMovement);
        });
    }

    findIdsByCollectionIds(collectionIds: readonly string[]): Promise<Map<string, string>> {
        const ids = collectionIds.filter(isUuid);
        if (ids.length === 0) return Promise.resolve(new Map<string, string>());
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(movementSchema)
                .createQueryBuilder("movement")
                .select(["movement.id", "movement.cobro_deuda_personal_id"])
                .where("movement.cobro_deuda_personal_id = ANY(:ids)", { ids })
                .getMany();
            const found = new Map<string, string>();
            for (const row of rows) {
                if (row.cobro_deuda_personal_id !== null) found.set(row.cobro_deuda_personal_id, row.id);
            }
            return found;
        });
    }

    findByInstallmentPurchase(purchaseId: string): Promise<Movement[]> {
        if (!isUuid(purchaseId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(movementSchema)
                .createQueryBuilder("movement")
                .where("movement.installment_purchase_id = :purchaseId", { purchaseId: purchaseId.toLowerCase() })
                .orderBy("movement.seq", "ASC")
                .getMany();
            return rows.map(toMovement);
        });
    }

    findByRecurringPayment(paymentId: string): Promise<Movement[]> {
        if (!isUuid(paymentId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(movementSchema)
                .createQueryBuilder("movement")
                .where("movement.recurring_payment_id = :paymentId", { paymentId: paymentId.toLowerCase() })
                .orderBy("movement.seq", "ASC")
                .getMany();
            return rows.map(toMovement);
        });
    }

    save(movement: Movement): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(movementSchema).upsert(toMovementRow(movement), ["id"]);
        });
    }

    deleteByAccounts(accountIds: readonly string[], scope: "collections" | "all"): Promise<void> {
        const ids = accountIds.filter(isUuid);
        if (ids.length === 0) return Promise.resolve();
        return this.guard(async () => {
            const collections = scope === "collections" ? { cobro_deuda_personal_id: Not(IsNull()) } : {};
            const movements = this.manager.getRepository(movementSchema);
            await movements.delete({ account_id: In(ids), ...collections });
            await movements.delete({ destination_account_id: In(ids), ...collections });
        });
    }

    delete(id: string): Promise<void> {
        if (!isUuid(id)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(movementSchema).delete({ id });
        });
    }
}
