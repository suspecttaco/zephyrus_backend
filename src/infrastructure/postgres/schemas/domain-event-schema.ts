import { EntitySchema } from "typeorm";
import { DomainAggregate, DomainEventType } from "../../../domain/domain-event-types.js";
import { sqlStringList } from "./sql-literals.js";

export interface DomainEventRow {
    id: string;
    seq?: string;
    tipo: string;
    agregado: string;
    agregado_id: string;
    grupo_id: string | null;
    actor_id: string;
    ip: string | null;
    ocurrido_en: Date;
    payload: Record<string, unknown>;
    antes: Record<string, unknown> | null;
    despues: Record<string, unknown> | null;
}

export const DOMAIN_EVENT_TYPES_SQL = sqlStringList(Object.values(DomainEventType));
export const DOMAIN_EVENT_AGGREGATES_SQL = sqlStringList(Object.values(DomainAggregate));

// Sin claves foráneas a propósito: el registro debe sobrevivir al borrado de usuarios y hogares.
export const domainEventSchema = new EntitySchema<DomainEventRow>({
    name: "eventos_dominio",
    tableName: "eventos_dominio",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_eventos_dominio" },
        seq: { type: "bigint", generated: "increment", insert: false, update: false },
        tipo: { type: "text" },
        agregado: { type: "text" },
        agregado_id: { type: "uuid" },
        grupo_id: { type: "uuid", nullable: true },
        actor_id: { type: "uuid" },
        ip: { type: "text", nullable: true },
        ocurrido_en: { type: "timestamptz" },
        payload: { type: "jsonb" },
        antes: { type: "jsonb", nullable: true },
        despues: { type: "jsonb", nullable: true },
    },
    uniques: [{ name: "uq_eventos_dominio_seq", columns: ["seq"] }],
    indices: [
        { name: "ix_eventos_dominio_grupo", columns: ["grupo_id", "seq"] },
        { name: "ix_eventos_dominio_actor", columns: ["actor_id", "seq"], where: `"grupo_id" IS NULL` },
        { name: "ix_eventos_dominio_agregado", columns: ["agregado", "agregado_id", "seq"] },
        { name: "ix_eventos_dominio_tipo", columns: ["tipo", "seq"] },
        { name: "ix_eventos_dominio_ocurrido_en", columns: ["ocurrido_en"] },
    ],
    checks: [
        { name: "ck_eventos_dominio_tipo", expression: `"tipo" IN (${DOMAIN_EVENT_TYPES_SQL})` },
        {
            name: "ck_eventos_dominio_agregado",
            expression: `"agregado" IN (${DOMAIN_EVENT_AGGREGATES_SQL}) AND split_part("tipo", '.', 1) = "agregado"`,
        },
        { name: "ck_eventos_dominio_payload", expression: `jsonb_typeof("payload") = 'object'` },
        { name: "ck_eventos_dominio_antes", expression: `"antes" IS NULL OR jsonb_typeof("antes") = 'object'` },
        { name: "ck_eventos_dominio_despues", expression: `"despues" IS NULL OR jsonb_typeof("despues") = 'object'` },
    ],
});
