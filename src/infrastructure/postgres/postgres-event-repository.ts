import type { QueryDeepPartialEntity } from "typeorm/query-builder/QueryPartialEntity.js";
import type { DomainEvent, StoredDomainEvent } from "../../domain/entities/domain-event.js";
import type { EventSearchQuery, IEventRepository } from "../../domain/repositories/event-repository.js";
import { PERSONAL_AGGREGATES } from "../../domain/personal-aggregates.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { withErasureWindow } from "./erasure-window.js";
import { toDomainEventRow, toStoredDomainEvent } from "./row-mappers.js";
import { domainEventSchema } from "./schemas/index.js";
import type { DomainEventRow } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

// Constante propia de este recurso: ningún otro código toma este candado asesor.
const EVENT_APPEND_LOCK = 7_300_201;

const EMPTY: Page<StoredDomainEvent> = { items: [], total: 0 };

export class PostgresEventRepository extends PostgresRepository implements IEventRepository {
    append(event: DomainEvent): Promise<StoredDomainEvent> {
        return this.guard(async () => {
            // El candado se conserva hasta el commit: así el orden de `seq` coincide con el orden de confirmación y
            // un lector por cursor nunca se salta una secuencia menor que aún no era visible.
            await this.manager.query("SELECT pg_advisory_xact_lock($1)", [EVENT_APPEND_LOCK]);
            const result = await this.manager
                .createQueryBuilder()
                .insert()
                .into(domainEventSchema)
                // El tipo recursivo de TypeORM no admite el JSON abierto de payload/antes/despues.
                .values(toDomainEventRow(event) as QueryDeepPartialEntity<DomainEventRow>)
                .returning("seq")
                .updateEntity(false)
                .execute();
            const [{ seq }] = result.raw as { seq: string }[];
            return { sequence: Number(seq), event };
        });
    }

    search(query: EventSearchQuery): Promise<Page<StoredDomainEvent>> {
        if (
            (query.aggregateId !== undefined && !isUuid(query.aggregateId)) ||
            (query.groupId !== undefined && !isUuid(query.groupId)) ||
            (query.visibility.kind !== "all" && !isUuid(query.visibility.userId))
        ) {
            return Promise.resolve(EMPTY);
        }
        return this.guard(async () => {
            const builder = this.manager.getRepository(domainEventSchema).createQueryBuilder("e");
            if (query.visibility.kind === "scoped") {
                // Un agregado personal con hogar solo lo ve su autor; el resto, el hogar o el autor sin hogar.
                builder.where(
                    `((e.agregado = ANY(:personal::text[]) AND e.actor_id = :userId)
                        OR (e.agregado <> ALL(:personal::text[])
                            AND (e.grupo_id = ANY(:groupIds::uuid[]) OR (e.grupo_id IS NULL AND e.actor_id = :userId))))`,
                    {
                        personal: [...PERSONAL_AGGREGATES],
                        groupIds: query.visibility.groupIds.filter(isUuid),
                        userId: query.visibility.userId,
                    },
                );
            }
            if (query.visibility.kind === "admin") {
                // IS DISTINCT FROM: un agregado personal sin actor tampoco se muestra.
                builder.where("NOT (e.agregado = ANY(:personal::text[]) AND e.actor_id IS DISTINCT FROM :userId)", {
                    personal: [...PERSONAL_AGGREGATES],
                    userId: query.visibility.userId,
                });
            }
            if (query.type !== undefined) builder.andWhere("e.tipo = :type", { type: query.type });
            if (query.aggregate !== undefined)
                builder.andWhere("e.agregado = :aggregate", { aggregate: query.aggregate });
            if (query.aggregateId !== undefined) {
                builder.andWhere("e.agregado_id = :aggregateId", { aggregateId: query.aggregateId });
            }
            if (query.groupId !== undefined) builder.andWhere("e.grupo_id = :groupId", { groupId: query.groupId });
            if (query.from !== undefined) builder.andWhere("e.ocurrido_en >= :from", { from: query.from });
            if (query.to !== undefined) builder.andWhere("e.ocurrido_en < :to", { to: query.to });

            const direction = (query.order ?? "desc") === "asc" ? "ASC" : "DESC";
            if (query.sortBy === "occurredAt")
                builder.orderBy("e.ocurrido_en", direction).addOrderBy("e.seq", direction);
            else builder.orderBy("e.seq", direction);
            return pageWithTotal(builder, query, toStoredDomainEvent);
        });
    }

    eraseActor(userId: string): Promise<void> {
        if (!isUuid(userId)) return Promise.resolve();
        return this.guard(async () => {
            await withErasureWindow(this.manager, async () => {
                await this.manager
                    .createQueryBuilder()
                    .delete()
                    .from(domainEventSchema)
                    .where("actor_id = :userId AND grupo_id IS NULL", { userId })
                    .execute();
                await this.manager
                    .createQueryBuilder()
                    .update(domainEventSchema)
                    .set({ ip: null })
                    .where("actor_id = :userId AND ip IS NOT NULL", { userId })
                    .execute();
            });
        });
    }

    readAfter(sequence: number, limit: number): Promise<StoredDomainEvent[]> {
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(domainEventSchema)
                .createQueryBuilder("e")
                .where("e.seq > :sequence", { sequence })
                .orderBy("e.seq", "ASC")
                .limit(limit)
                .getMany();
            return rows.map(toStoredDomainEvent);
        });
    }
}
