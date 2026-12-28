import type { QueryDeepPartialEntity } from "typeorm/query-builder/QueryPartialEntity.js";
import type { AuditEntry, StoredAuditEntry } from "../../domain/entities/audit-entry.js";
import type {
    AuditSearchQuery,
    IAuditLogRepository,
    StoredAuditRecord,
} from "../../domain/repositories/audit-log-repository.js";
import { PERSONAL_AGGREGATES } from "../../domain/personal-aggregates.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { withErasureWindow } from "./erasure-window.js";
import { toAuditLogRow, toStoredAuditRecord } from "./row-mappers.js";
import { auditLogSchema } from "./schemas/index.js";
import type { AuditLogRow } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const EMPTY: Page<StoredAuditRecord> = { items: [], total: 0 };

export class PostgresAuditLogRepository extends PostgresRepository implements IAuditLogRepository {
    // Sin candado propio: corre tras el append de eventos, que ya sostiene su candado asesor hasta el commit,
    // así que el orden de `seq` coincide con el orden de confirmación.
    append(entry: AuditEntry): Promise<StoredAuditEntry> {
        return this.guard(async () => {
            const result = await this.manager
                .createQueryBuilder()
                .insert()
                .into(auditLogSchema)
                // El tipo recursivo de TypeORM no admite el JSON abierto de antes/despues.
                .values(toAuditLogRow(entry) as QueryDeepPartialEntity<AuditLogRow>)
                .returning("seq")
                .updateEntity(false)
                .execute();
            const [{ seq }] = result.raw as { seq: string }[];
            return { sequence: Number(seq), entry };
        });
    }

    eraseActor(userId: string, subject: string): Promise<void> {
        if (!isUuid(userId)) return Promise.resolve();
        return this.guard(async () => {
            const update = () => this.manager.createQueryBuilder().update(auditLogSchema);
            const personalState = (column: string) => () =>
                `CASE WHEN "grupo_id" IS NULL THEN NULL ELSE "${column}" END`;
            await withErasureWindow(this.manager, async () => {
                await update()
                    .set({ ip: null, sujeto: null, antes: personalState("antes"), despues: personalState("despues") })
                    .where("actor_id = :userId", { userId })
                    .execute();
                await update()
                    .set({ ip: null, sujeto: null })
                    .where("actor_id IS NULL AND sujeto = :subject", { subject })
                    .execute();
            });
        });
    }

    search(query: AuditSearchQuery): Promise<Page<StoredAuditRecord>> {
        if (
            (query.actorId !== undefined && !isUuid(query.actorId)) ||
            (query.entityId !== undefined && !isUuid(query.entityId)) ||
            (query.visibility.kind === "admin" && !isUuid(query.visibility.userId))
        ) {
            return Promise.resolve(EMPTY);
        }
        return this.guard(async () => {
            const builder = this.manager.getRepository(auditLogSchema).createQueryBuilder("a");
            if (query.visibility.kind === "admin") {
                // Las filas de seguridad usan entidad auth|access|security: nunca coinciden con un agregado personal.
                builder.andWhere(
                    `((a.entidad = ANY(:personal::text[]) AND a.actor_id = :userId)
                        OR (a.entidad <> ALL(:personal::text[])
                            AND (a.grupo_id IS NULL OR a.grupo_id = ANY(:groupIds::uuid[]))))`,
                    {
                        personal: [...PERSONAL_AGGREGATES],
                        groupIds: query.visibility.groupIds.filter(isUuid),
                        userId: query.visibility.userId,
                    },
                );
            }
            if (query.actorId !== undefined) builder.andWhere("a.actor_id = :actorId", { actorId: query.actorId });
            if (query.entity !== undefined) builder.andWhere("a.entidad = :entity", { entity: query.entity });
            if (query.entityId !== undefined)
                builder.andWhere("a.entidad_id = :entityId", { entityId: query.entityId });
            if (query.action !== undefined) builder.andWhere("a.accion = :action", { action: query.action });
            if (query.outcome !== undefined) builder.andWhere("a.resultado = :outcome", { outcome: query.outcome });
            if (query.from !== undefined) builder.andWhere("a.ocurrido_en >= :from", { from: query.from });
            if (query.to !== undefined) builder.andWhere("a.ocurrido_en < :to", { to: query.to });

            const direction = (query.order ?? "desc") === "asc" ? "ASC" : "DESC";
            if (query.sortBy === "occurredAt")
                builder.orderBy("a.ocurrido_en", direction).addOrderBy("a.seq", direction);
            else builder.orderBy("a.seq", direction);
            return pageWithTotal(builder, query, toStoredAuditRecord);
        });
    }
}
