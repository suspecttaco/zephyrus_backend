import { IsNull } from "typeorm";
import type { Group } from "../../domain/entities/group.js";
import type { GroupListQuery, GroupSortField, IGroupRepository } from "../../domain/repositories/group-repository.js";
import type { Page, ReadOptions } from "../../domain/repositories/pagination.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toGroup, toGroupRow } from "./row-mappers.js";
import { groupSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Readonly<Record<GroupSortField, string>> = {
    id: "g.id",
    name: 'g.nombre COLLATE "C"',
    createdAt: "g.creado_en",
    updatedAt: "g.actualizado_en",
};

export class PostgresGroupRepository extends PostgresRepository implements IGroupRepository {
    findById(id: string, options: ReadOptions = {}): Promise<Group | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(groupSchema)
                .findOne({ where: options.includeDeleted ? { id } : { id, eliminado_en: IsNull() } });
            return row ? toGroup(row) : null;
        });
    }

    async lockForUpdate(id: string): Promise<void> {
        if (!isUuid(id)) return;
        await this.guard(() =>
            this.manager
                .getRepository(groupSchema)
                .createQueryBuilder("g")
                .select("g.id", "id")
                .where("g.id = :id", { id })
                .setLock("pessimistic_write")
                .getRawOne(),
        );
    }

    findByUser(userId: string): Promise<Group[]> {
        if (!isUuid(userId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(groupSchema)
                .createQueryBuilder("g")
                .innerJoin("miembros_grupo", "m", "m.grupo_id = g.id")
                .where("m.usuario_id = :userId", { userId })
                .andWhere("g.eliminado_en IS NULL")
                .orderBy("g.seq", "ASC")
                .getMany();
            return rows.map(toGroup);
        });
    }

    list(query: GroupListQuery): Promise<Page<Group>> {
        if (query.createdBy !== undefined && !isUuid(query.createdBy)) {
            return Promise.resolve({ items: [], total: 0 });
        }
        return this.guard(async () => {
            const builder = this.manager.getRepository(groupSchema).createQueryBuilder("g");
            if (!query.includeDeleted) builder.andWhere("g.eliminado_en IS NULL");
            if (query.createdBy !== undefined)
                builder.andWhere("g.creado_por = :createdBy", { createdBy: query.createdBy });
            applyOrder(builder, SORT_COLUMNS[query.sortBy ?? "createdAt"], "g.seq", query.order ?? "asc");
            return pageWithTotal(builder, query, toGroup);
        });
    }

    listByMember(userId: string, query: GroupListQuery): Promise<Page<Group>> {
        if (!isUuid(userId) || (query.createdBy !== undefined && !isUuid(query.createdBy))) {
            return Promise.resolve({ items: [], total: 0 });
        }
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(groupSchema)
                .createQueryBuilder("g")
                .innerJoin("miembros_grupo", "m", "m.grupo_id = g.id")
                .where("m.usuario_id = :userId", { userId });
            if (!query.includeDeleted) builder.andWhere("g.eliminado_en IS NULL");
            if (query.createdBy !== undefined)
                builder.andWhere("g.creado_por = :createdBy", { createdBy: query.createdBy });
            applyOrder(builder, SORT_COLUMNS[query.sortBy ?? "createdAt"], "g.seq", query.order ?? "asc");
            return pageWithTotal(builder, query, toGroup);
        });
    }

    save(group: Group): Promise<void> {
        return this.guard(async () => {
            await this.manager
                .createQueryBuilder()
                .insert()
                .into(groupSchema)
                .values(toGroupRow(group))
                .orUpdate(["nombre", "descripcion", "creado_por", "actualizado_en"], ["id"])
                .updateEntity(false)
                .execute();
        });
    }

    softDelete(id: string, at: Date): Promise<boolean> {
        if (!isUuid(id)) return Promise.resolve(false);
        return this.guard(async () => {
            const result = await this.manager
                .createQueryBuilder()
                .update(groupSchema)
                .set({ eliminado_en: at, actualizado_en: at })
                .where("id = :id AND eliminado_en IS NULL", { id })
                .execute();
            return (result.affected ?? 0) > 0;
        });
    }
}
