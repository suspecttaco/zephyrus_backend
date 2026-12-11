import type { Movement } from "../../domain/entities/movement.js";
import { MovementType } from "../../domain/enums.js";
import type {
    IMovementRepository,
    IncomingTransferSearchQuery,
    MovementSearchQuery,
    MovementSortField,
} from "../../domain/repositories/movement-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toMovement, toMovementRow } from "./row-mappers.js";
import { movementSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Record<MovementSortField, string> = {
    id: "movement.id",
    date: "movement.date",
    amountInCents: "movement.amount_cents",
    createdAt: "movement.created_at",
};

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
            if (query.type !== undefined) builder.andWhere("movement.type = :type", { type: query.type });
            if (query.category !== undefined) {
                builder.andWhere("movement.category = :category", { category: query.category });
            }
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

    delete(id: string): Promise<void> {
        if (!isUuid(id)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(movementSchema).delete({ id });
        });
    }
}
