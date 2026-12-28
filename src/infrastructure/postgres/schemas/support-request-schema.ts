import { EntitySchema } from "typeorm";
import {
    SupportCanceller,
    SupportFailure,
    SupportKind,
    SupportStatus,
} from "../../../domain/entities/support-request.js";
import { restrictForeignKey } from "./foreign-key.js";
import { sqlStringList } from "./sql-literals.js";

export interface SupportRequestRow {
    id: string;
    user_id: string;
    requested_by: string;
    kind: string;
    status: string;
    reason: string;
    previous_email: string;
    new_email: string | null;
    created_at: Date;
    expires_at: Date | null;
    confirmed_at: Date | null;
    notice_sent_at: Date | null;
    applies_at: Date | null;
    closed_at: Date | null;
    cancelled_by: string | null;
    failure_reason: string | null;
    delivery_attempts: number;
    next_attempt_at: Date | null;
    delivered_at: Date | null;
    previous_notice_pending: boolean;
}

const nullableTime = { type: "timestamptz", nullable: true } as const;
const oneOf = (column: string, values: Record<string, string>): string =>
    `"${column}" IN (${sqlStringList(Object.values(values))})`;

export const supportRequestSchema = new EntitySchema<SupportRequestRow>({
    name: "solicitudes_soporte",
    tableName: "solicitudes_soporte",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_solicitudes_soporte" },
        user_id: { type: "uuid" },
        requested_by: { type: "uuid" },
        kind: { type: "text" },
        status: { type: "text" },
        reason: { type: "varchar", length: 500 },
        previous_email: { type: "text" },
        new_email: { type: "text", nullable: true },
        created_at: { type: "timestamptz" },
        expires_at: nullableTime,
        confirmed_at: nullableTime,
        notice_sent_at: nullableTime,
        applies_at: nullableTime,
        closed_at: nullableTime,
        cancelled_by: { type: "text", nullable: true },
        failure_reason: { type: "text", nullable: true },
        delivery_attempts: { type: "integer", default: 0 },
        next_attempt_at: nullableTime,
        delivered_at: nullableTime,
        previous_notice_pending: { type: "boolean", default: false },
    },
    foreignKeys: [
        restrictForeignKey("fk_solicitudes_soporte_usuario", "user_id", "users"),
        restrictForeignKey("fk_solicitudes_soporte_solicitante", "requested_by", "users"),
    ],
    indices: [
        {
            name: "uq_solicitudes_soporte_abierta",
            columns: ["user_id"],
            unique: true,
            where: `"status" IN ('AWAITING_CONFIRMATION', 'SCHEDULED')`,
        },
        { name: "ix_solicitudes_soporte_usuario", columns: ["user_id", "created_at"] },
        { name: "ix_solicitudes_soporte_solicitante", columns: ["requested_by", "created_at"] },
        { name: "ix_solicitudes_soporte_creada", columns: ["created_at", "id"] },
        {
            name: "ix_solicitudes_soporte_pendientes",
            columns: ["next_attempt_at"],
            where: `"next_attempt_at" IS NOT NULL`,
        },
    ],
    checks: [
        { name: "ck_solicitudes_soporte_kind", expression: oneOf("kind", SupportKind) },
        { name: "ck_solicitudes_soporte_status", expression: oneOf("status", SupportStatus) },
        { name: "ck_solicitudes_soporte_cancelled_by", expression: oneOf("cancelled_by", SupportCanceller) },
        { name: "ck_solicitudes_soporte_failure", expression: oneOf("failure_reason", SupportFailure) },
    ],
});
