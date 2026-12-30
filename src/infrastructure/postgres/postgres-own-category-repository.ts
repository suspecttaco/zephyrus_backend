import type { CategoryScope, OwnCategory } from "../../domain/category-list.js";
import type { IOwnCategoryRepository } from "../../domain/repositories/own-category-repository.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toOwnCategory, toOwnCategoryRow } from "./row-mappers.js";
import { ownCategorySchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const REFERENCED = `SELECT EXISTS (SELECT 1 FROM "gastos" WHERE "categoria_propia_id" = $1)
    OR EXISTS (SELECT 1 FROM "presupuestos" WHERE "categoria_propia_id" = $1)
    OR EXISTS (SELECT 1 FROM "movements" WHERE "categoria_propia_id" = $1)
    OR EXISTS (SELECT 1 FROM "pagos_recurrentes" WHERE "categoria_propia_id" = $1)
    OR EXISTS (SELECT 1 FROM "installment_purchases" WHERE "categoria_propia_id" = $1) AS "referenced"`;

export class PostgresOwnCategoryRepository extends PostgresRepository implements IOwnCategoryRepository {
    listByScope(scope: CategoryScope): Promise<OwnCategory[]> {
        const where = "userId" in scope ? { usuario_id: scope.userId } : { grupo_id: scope.groupId };
        if (!isUuid("userId" in scope ? scope.userId : scope.groupId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager.getRepository(ownCategorySchema).find({ where, order: { seq: "ASC" } });
            return rows.map(toOwnCategory);
        });
    }

    save(category: OwnCategory): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .createQueryBuilder()
                .insert()
                .into(ownCategorySchema)
                .values(toOwnCategoryRow(category))
                .orUpdate(["nombre", "archivada_en", "actualizado_en"], ["id"])
                .updateEntity(false)
                .execute();
        });
    }

    delete(id: string): Promise<void> {
        if (!isUuid(id)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(ownCategorySchema).delete({ id });
        });
    }

    deleteByUser(userId: string): Promise<void> {
        if (!isUuid(userId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(ownCategorySchema).delete({ usuario_id: userId });
        });
    }

    isReferenced(id: string): Promise<boolean> {
        if (!isUuid(id)) return Promise.resolve(false);
        return this.guard(async () => {
            const [row] = await this.manager.query<{ referenced: boolean }[]>(REFERENCED, [id]);
            return row.referenced;
        });
    }
}
