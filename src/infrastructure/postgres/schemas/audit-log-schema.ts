import { EntitySchema } from "typeorm";
import {
    ALL_AUDIT_ACTIONS,
    ALL_AUDIT_ENTITIES,
    AuditOutcome,
    OUTCOME_OF,
    SecurityAuditAction,
} from "../../../domain/security-audit-types.js";
import { sqlStringList } from "./sql-literals.js";

export interface AuditLogRow {
    id: string;
    seq?: string;
    evento_id: string | null;
    accion: string;
    entidad: string;
    entidad_id: string | null;
    grupo_id: string | null;
    actor_id: string | null;
    ip: string | null;
    ocurrido_en: Date;
    antes: Record<string, unknown> | null;
    despues: Record<string, unknown> | null;
    resultado: string;
    motivo: string | null;
    recurso: string | null;
    sujeto: string | null;
}

export const AUDIT_ACTIONS_SQL = sqlStringList(ALL_AUDIT_ACTIONS);
export const AUDIT_ENTITIES_SQL = sqlStringList(ALL_AUDIT_ENTITIES);
export const AUDIT_OUTCOMES_SQL = sqlStringList(Object.values(AuditOutcome));
export const SECURITY_ACTIONS_SQL = sqlStringList(Object.values(SecurityAuditAction));

function actionsWith(outcome: AuditOutcome): string {
    return sqlStringList(Object.values(SecurityAuditAction).filter((action) => OUTCOME_OF[action] === outcome));
}

const ACCION_RESULTADO_SQL = [
    ...Object.values(AuditOutcome).map(
        (outcome) => `("accion" IN (${actionsWith(outcome)}) AND "resultado" = '${outcome}')`,
    ),
    `("accion" NOT IN (${SECURITY_ACTIONS_SQL}) AND "resultado" = 'success')`,
].join(" OR ");

const FORMA_SQL = `("accion" NOT IN (${SECURITY_ACTIONS_SQL}) AND "evento_id" IS NOT NULL AND "entidad_id" IS NOT NULL AND "actor_id" IS NOT NULL AND "motivo" IS NULL AND "recurso" IS NULL AND "sujeto" IS NULL) OR ("accion" IN (${SECURITY_ACTIONS_SQL}) AND "evento_id" IS NULL AND "grupo_id" IS NULL AND "antes" IS NULL AND "despues" IS NULL)`;

const TEXTO_SQL = `char_length("motivo") <= 40 AND char_length("recurso") <= 200 AND ("sujeto" IS NULL OR "sujeto" ~ '^[0-9a-f]{16}$') AND ("recurso" IS NULL OR "accion" = 'security.audit_suppressed' OR "recurso" ~ '^[A-Z]{3,7} /[A-Za-z0-9_:./-]{0,190}$')`;

// Sin claves foráneas a propósito: la bitácora debe sobrevivir al borrado de usuarios, hogares y eventos.
export const auditLogSchema = new EntitySchema<AuditLogRow>({
    name: "audit_logs",
    tableName: "audit_logs",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_audit_logs" },
        seq: { type: "bigint", generated: "increment", insert: false, update: false },
        evento_id: { type: "uuid", nullable: true },
        accion: { type: "text" },
        entidad: { type: "text" },
        entidad_id: { type: "uuid", nullable: true },
        grupo_id: { type: "uuid", nullable: true },
        actor_id: { type: "uuid", nullable: true },
        ip: { type: "text", nullable: true },
        ocurrido_en: { type: "timestamptz" },
        antes: { type: "jsonb", nullable: true },
        despues: { type: "jsonb", nullable: true },
        resultado: { type: "text", default: "success" },
        motivo: { type: "text", nullable: true },
        recurso: { type: "text", nullable: true },
        sujeto: { type: "text", nullable: true },
    },
    uniques: [
        { name: "uq_audit_logs_seq", columns: ["seq"] },
        { name: "uq_audit_logs_evento", columns: ["evento_id"] },
    ],
    indices: [
        { name: "ix_audit_logs_actor", columns: ["actor_id", "seq"] },
        { name: "ix_audit_logs_entidad", columns: ["entidad", "entidad_id", "seq"] },
        { name: "ix_audit_logs_accion", columns: ["accion", "seq"] },
        { name: "ix_audit_logs_ocurrido_en", columns: ["ocurrido_en"] },
        { name: "ix_audit_logs_resultado", columns: ["resultado", "seq"], where: `"resultado" <> 'success'` },
    ],
    checks: [
        { name: "ck_audit_logs_accion", expression: `"accion" IN (${AUDIT_ACTIONS_SQL})` },
        {
            name: "ck_audit_logs_entidad",
            expression: `"entidad" IN (${AUDIT_ENTITIES_SQL}) AND split_part("accion", '.', 1) = "entidad"`,
        },
        { name: "ck_audit_logs_antes", expression: `"antes" IS NULL OR jsonb_typeof("antes") = 'object'` },
        { name: "ck_audit_logs_despues", expression: `"despues" IS NULL OR jsonb_typeof("despues") = 'object'` },
        { name: "ck_audit_logs_resultado", expression: `"resultado" IN (${AUDIT_OUTCOMES_SQL})` },
        { name: "ck_audit_logs_accion_resultado", expression: ACCION_RESULTADO_SQL },
        { name: "ck_audit_logs_forma", expression: FORMA_SQL },
        { name: "ck_audit_logs_texto", expression: TEXTO_SQL },
    ],
});
