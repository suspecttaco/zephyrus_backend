import type { HouseholdDebtCollection } from "../../domain/entities/household-debt-collection.js";
import type {
    HouseholdDebtCollectionSearchQuery,
    IHouseholdDebtCollectionRepository,
} from "../../domain/repositories/household-debt-collection-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toHouseholdDebtCollection, toHouseholdDebtCollectionRow } from "./row-mappers.js";
import { householdDebtCollectionSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

export class PostgresHouseholdDebtCollectionRepository
    extends PostgresRepository
    implements IHouseholdDebtCollectionRepository
{
    search(query: HouseholdDebtCollectionSearchQuery): Promise<Page<HouseholdDebtCollection>> {
        if (!isUuid(query.debtId)) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(householdDebtCollectionSchema)
                .createQueryBuilder("c")
                .where("c.deuda_id = :debtId", { debtId: query.debtId.toLowerCase() });
            applyOrder(builder, "c.creado_en", "c.id", "desc");
            return pageWithTotal(builder, query, toHouseholdDebtCollection);
        });
    }

    countByDebt(debtId: string): Promise<number> {
        if (!isUuid(debtId)) return Promise.resolve(0);
        return this.guard(() =>
            this.manager
                .getRepository(householdDebtCollectionSchema)
                .count({ where: { deuda_id: debtId.toLowerCase() } }),
        );
    }

    findByGroup(groupId: string): Promise<HouseholdDebtCollection[]> {
        if (!isUuid(groupId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(householdDebtCollectionSchema)
                .createQueryBuilder("c")
                .where("c.grupo_id = :groupId", { groupId: groupId.toLowerCase() })
                .orderBy("c.creado_en", "ASC")
                .addOrderBy("c.id", "ASC")
                .getMany();
            return rows.map(toHouseholdDebtCollection);
        });
    }

    findByIdempotencyKey(debtId: string, actorUserId: string, key: string): Promise<HouseholdDebtCollection | null> {
        if (!isUuid(debtId) || !isUuid(actorUserId)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager.getRepository(householdDebtCollectionSchema).findOne({
                where: {
                    deuda_id: debtId.toLowerCase(),
                    cobrado_por: actorUserId.toLowerCase(),
                    clave_idempotencia: key,
                },
            });
            return row ? toHouseholdDebtCollection(row) : null;
        });
    }

    save(collection: HouseholdDebtCollection): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .getRepository(householdDebtCollectionSchema)
                .insert(toHouseholdDebtCollectionRow(collection));
        });
    }
}
