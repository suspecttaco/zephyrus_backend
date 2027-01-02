import { In } from "typeorm";
import type { DebtCollection } from "../../domain/entities/debt-collection.js";
import type {
    DebtCollectionSearchQuery,
    IDebtCollectionRepository,
} from "../../domain/repositories/debt-collection-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toDebtCollection, toDebtCollectionRow } from "./row-mappers.js";
import { debtCollectionSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

export class PostgresDebtCollectionRepository extends PostgresRepository implements IDebtCollectionRepository {
    findById(id: string): Promise<DebtCollection | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(debtCollectionSchema)
                .findOne({ where: { id: id.toLowerCase() } });
            return row ? toDebtCollection(row) : null;
        });
    }

    findByIds(ids: readonly string[]): Promise<DebtCollection[]> {
        const valid = ids.filter(isUuid);
        if (valid.length === 0) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(debtCollectionSchema)
                .createQueryBuilder("c")
                .where("c.id = ANY(:ids)", { ids: valid })
                .getMany();
            return rows.map(toDebtCollection);
        });
    }

    search(query: DebtCollectionSearchQuery): Promise<Page<DebtCollection>> {
        if (!isUuid(query.debtId)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(debtCollectionSchema)
                .createQueryBuilder("c")
                .where("c.deuda_id = :debtId", { debtId: query.debtId });
            applyOrder(builder, "c.creado_en", "c.id", "desc");
            return pageWithTotal(builder, query, toDebtCollection);
        });
    }

    countByDebt(debtId: string): Promise<number> {
        if (!isUuid(debtId)) return Promise.resolve(0);
        return this.guard(async () =>
            this.manager.getRepository(debtCollectionSchema).count({ where: { deuda_id: debtId } }),
        );
    }

    findByIdempotencyKey(debtId: string, key: string): Promise<DebtCollection | null> {
        if (!isUuid(debtId)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(debtCollectionSchema)
                .findOne({ where: { deuda_id: debtId, clave_idempotencia: key } });
            return row ? toDebtCollection(row) : null;
        });
    }

    findByDebtsAndKey(debtIds: readonly string[], key: string): Promise<DebtCollection[]> {
        const ids = debtIds.filter(isUuid);
        if (ids.length === 0) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(debtCollectionSchema)
                .createQueryBuilder("c")
                .where("c.deuda_id = ANY(:ids)", { ids })
                .andWhere("c.clave_idempotencia = :key", { key })
                .getMany();
            return rows.map(toDebtCollection);
        });
    }

    deleteByDebts(debtIds: readonly string[]): Promise<void> {
        const ids = debtIds.filter(isUuid);
        if (ids.length === 0) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(debtCollectionSchema).delete({ deuda_id: In(ids) });
        });
    }

    save(collection: DebtCollection): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(debtCollectionSchema).insert(toDebtCollectionRow(collection));
        });
    }
}
