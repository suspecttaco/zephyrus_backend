import { EntitySchema } from "typeorm";
import { SettlementStatus } from "../../../domain/enums.js";
import { restrictForeignKey } from "./foreign-key.js";
import { sqlStringList } from "./sql-literals.js";

export interface SettlementHistoryRow {
    id: string;
    seq?: string;
    liquidacion_id: string;
    estado_anterior: string | null;
    estado_nuevo: string;
    actor_id: string;
    notas: string | null;
    creado_en: Date;
}

const STATUSES = sqlStringList(Object.values(SettlementStatus));

export const settlementHistorySchema = new EntitySchema<SettlementHistoryRow>({
    name: "liquidacion_historial",
    tableName: "liquidacion_historial",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_liquidacion_historial" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        liquidacion_id: { type: "uuid" },
        estado_anterior: { type: "text", nullable: true },
        estado_nuevo: { type: "text" },
        actor_id: { type: "uuid" },
        notas: { type: "text", nullable: true },
        creado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_liquidacion_historial_liquidacion", "liquidacion_id", "liquidaciones"),
        restrictForeignKey("fk_liquidacion_historial_actor", "actor_id", "users"),
    ],
    indices: [
        { name: "ix_liquidacion_historial_liquidacion", columns: ["liquidacion_id", "seq"] },
        { name: "ix_liquidacion_historial_creado_en", columns: ["creado_en"] },
    ],
    checks: [
        { name: "ck_liquidacion_historial_estado_nuevo", expression: `"estado_nuevo" IN (${STATUSES})` },
        {
            name: "ck_liquidacion_historial_estado_anterior",
            expression: `"estado_anterior" IS NULL OR "estado_anterior" IN (${STATUSES})`,
        },
        {
            name: "ck_liquidacion_historial_cambio",
            expression: `"estado_anterior" IS NULL OR "estado_anterior" <> "estado_nuevo"`,
        },
        { name: "ck_liquidacion_historial_notas", expression: `"notas" IS NULL OR btrim("notas") <> ''` },
    ],
});
