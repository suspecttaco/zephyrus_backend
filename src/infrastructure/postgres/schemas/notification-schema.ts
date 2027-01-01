import { EntitySchema } from "typeorm";
import { NotificationType } from "../../../domain/enums.js";
import { centsTransformer } from "../value-transformers.js";
import { restrictForeignKey } from "./foreign-key.js";
import { sqlStringList } from "./sql-literals.js";

const DEBT_TYPES = sqlStringList(Object.values(NotificationType).filter((type) => type.startsWith("HOUSEHOLD_DEBT_")));

const REMINDER_TYPES = sqlStringList([
    NotificationType.CARD_PAYMENT_REMINDER,
    NotificationType.INSTALLMENT_CHARGE_REMINDER,
    NotificationType.RECURRING_PAYMENT_REMINDER,
    NotificationType.DEBT_PAYMENT_REMINDER,
    NotificationType.DEBT_COLLECTION_REMINDER,
]);

const NO_REMINDER_COLUMNS = `"fecha_vencimiento" IS NULL AND "pago_recurrente_id" IS NULL AND "deuda_personal_id" IS NULL`;

const REMINDER_COMMON = `"fecha_vencimiento" IS NOT NULL AND "clave_origen" IS NOT NULL AND "liquidacion_id" IS NULL AND "historial_id" IS NULL AND "actor_id" IS NULL AND "fecha_corte" IS NULL`;

const HOUSEHOLD_SOURCE = `"deuda_hogar_id" IS NOT NULL AND "grupo_id" IS NOT NULL AND "cuenta_id" IS NULL AND "pago_recurrente_id" IS NULL AND "deuda_personal_id" IS NULL`;

// Orígenes exclusivos: novedad, corte de tarjeta, deuda del hogar, liquidación y recordatorios (una fuente según su tipo).
const PREVIOUS_ORIGINS = [
    `("tipo" = 'CARD_CUTOFF_REMINDER' AND "cuenta_id" IS NOT NULL AND "fecha_corte" IS NOT NULL AND "liquidacion_id" IS NULL AND "grupo_id" IS NULL AND "historial_id" IS NULL AND "actor_id" IS NULL AND "deuda_hogar_id" IS NULL AND "clave_origen" IS NULL AND ${NO_REMINDER_COLUMNS})`,
    `("tipo" IN (${DEBT_TYPES}) AND "deuda_hogar_id" IS NOT NULL AND "clave_origen" IS NOT NULL AND "grupo_id" IS NOT NULL AND "actor_id" IS NOT NULL AND "cuenta_id" IS NULL AND "fecha_corte" IS NULL AND "liquidacion_id" IS NULL AND "historial_id" IS NULL AND ${NO_REMINDER_COLUMNS})`,
    `("tipo" <> 'CARD_CUTOFF_REMINDER' AND "tipo" NOT IN (${DEBT_TYPES}, ${REMINDER_TYPES}) AND "cuenta_id" IS NULL AND "fecha_corte" IS NULL AND "deuda_hogar_id" IS NULL AND "clave_origen" IS NULL AND "liquidacion_id" IS NOT NULL AND "grupo_id" IS NOT NULL AND "historial_id" IS NOT NULL AND "actor_id" IS NOT NULL AND ${NO_REMINDER_COLUMNS})`,
    `("tipo" IN ('CARD_PAYMENT_REMINDER', 'INSTALLMENT_CHARGE_REMINDER') AND ${REMINDER_COMMON} AND "cuenta_id" IS NOT NULL AND "pago_recurrente_id" IS NULL AND "deuda_personal_id" IS NULL AND "deuda_hogar_id" IS NULL AND "grupo_id" IS NULL)`,
    `("tipo" = 'RECURRING_PAYMENT_REMINDER' AND ${REMINDER_COMMON} AND "cuenta_id" IS NOT NULL AND "pago_recurrente_id" IS NOT NULL AND "deuda_personal_id" IS NULL AND "deuda_hogar_id" IS NULL AND "grupo_id" IS NULL)`,
    `("tipo" IN ('DEBT_PAYMENT_REMINDER', 'DEBT_COLLECTION_REMINDER') AND ${REMINDER_COMMON} AND ${HOUSEHOLD_SOURCE})`,
    `("tipo" = 'DEBT_COLLECTION_REMINDER' AND ${REMINDER_COMMON} AND "deuda_personal_id" IS NOT NULL AND "deuda_hogar_id" IS NULL AND "grupo_id" IS NULL AND "cuenta_id" IS NULL AND "pago_recurrente_id" IS NULL)`,
].join(" OR ");

const NO_OTHER_ORIGIN = [
    "liquidacion_id",
    "grupo_id",
    "historial_id",
    "actor_id",
    "cuenta_id",
    "fecha_corte",
    "deuda_hogar_id",
    "clave_origen",
    "fecha_vencimiento",
    "pago_recurrente_id",
    "deuda_personal_id",
]
    .map((column) => `"${column}" IS NULL`)
    .join(" AND ");

export const NOTIFICATION_ORIGIN_CHECK = `("tipo" = 'RELEASE_NOTE' AND "novedad_id" IS NOT NULL AND ${NO_OTHER_ORIGIN}) OR ("tipo" <> 'RELEASE_NOTE' AND "novedad_id" IS NULL AND (${PREVIOUS_ORIGINS}))`;

export interface NotificationRow {
    id: string;
    seq?: string;
    usuario_id: string;
    tipo: string;
    liquidacion_id: string | null;
    grupo_id: string | null;
    historial_id: string | null;
    actor_id: string | null;
    cuenta_id: string | null;
    fecha_corte: string | null;
    deuda_hogar_id: string | null;
    clave_origen: string | null;
    fecha_vencimiento: string | null;
    pago_recurrente_id: string | null;
    deuda_personal_id: string | null;
    novedad_id: string | null;
    monto_centavos: number | null;
    mensaje: string;
    leida_en: Date | null;
    creado_en: Date;
}

// ix_notificaciones_usuario (bandeja: usuario, creado_en DESC, seq DESC) no se declara aquí: un EntitySchema no expresa
// el orden descendente de una columna del índice; ver expression-indexes.ts.
export const notificationSchema = new EntitySchema<NotificationRow>({
    name: "notificaciones",
    tableName: "notificaciones",
    columns: {
        id: { type: "uuid", primary: true, primaryKeyConstraintName: "pk_notificaciones" },
        seq: { type: "bigint", generated: "increment", select: false, insert: false, update: false },
        usuario_id: { type: "uuid" },
        tipo: { type: "text" },
        liquidacion_id: { type: "uuid", nullable: true },
        grupo_id: { type: "uuid", nullable: true },
        historial_id: { type: "uuid", nullable: true },
        actor_id: { type: "uuid", nullable: true },
        cuenta_id: { type: "uuid", nullable: true },
        fecha_corte: { type: "date", nullable: true },
        deuda_hogar_id: { type: "uuid", nullable: true },
        clave_origen: { type: "text", nullable: true },
        fecha_vencimiento: { type: "date", nullable: true },
        pago_recurrente_id: { type: "uuid", nullable: true },
        deuda_personal_id: { type: "uuid", nullable: true },
        novedad_id: { type: "uuid", nullable: true },
        monto_centavos: { type: "bigint", nullable: true, transformer: centsTransformer },
        mensaje: { type: "text" },
        leida_en: { type: "timestamptz", nullable: true },
        creado_en: { type: "timestamptz" },
    },
    foreignKeys: [
        restrictForeignKey("fk_notificaciones_usuario", "usuario_id", "users"),
        restrictForeignKey("fk_notificaciones_actor", "actor_id", "users"),
        restrictForeignKey("fk_notificaciones_liquidacion", "liquidacion_id", "liquidaciones"),
        restrictForeignKey("fk_notificaciones_grupo", "grupo_id", "grupos_hogar"),
        restrictForeignKey("fk_notificaciones_historial", "historial_id", "liquidacion_historial"),
        restrictForeignKey("fk_notificaciones_deuda_hogar", "deuda_hogar_id", "deudas_hogar"),
        restrictForeignKey("fk_notificaciones_novedad", "novedad_id", "novedades"),
    ],
    uniques: [{ name: "uq_notificaciones_historial_usuario", columns: ["historial_id", "usuario_id"] }],
    indices: [
        {
            name: "uq_notificaciones_deuda_hogar_origen",
            columns: ["deuda_hogar_id", "clave_origen", "usuario_id"],
            unique: true,
            where: `"deuda_hogar_id" IS NOT NULL`,
        },
        {
            name: "uq_notificaciones_recordatorio",
            columns: ["usuario_id", "clave_origen"],
            unique: true,
            where: `"fecha_vencimiento" IS NOT NULL`,
        },
        {
            name: "uq_notificaciones_novedad",
            columns: ["usuario_id", "novedad_id"],
            unique: true,
            where: `"novedad_id" IS NOT NULL`,
        },
        {
            name: "ix_notificaciones_usuario_no_leidas",
            columns: ["usuario_id"],
            where: `"leida_en" IS NULL`,
        },
    ],
    checks: [
        { name: "ck_notificaciones_tipo", expression: `"tipo" IN (${sqlStringList(Object.values(NotificationType))})` },
        {
            name: "ck_notificaciones_origen",
            expression: NOTIFICATION_ORIGIN_CHECK,
        },
        {
            name: "ck_notificaciones_monto",
            // El IS NOT NULL es necesario: un CHECK que evalúa a NULL se da por cumplido.
            expression: `("tipo" = 'RELEASE_NOTE' AND "monto_centavos" IS NULL) OR ("tipo" <> 'RELEASE_NOTE' AND "monto_centavos" IS NOT NULL AND "monto_centavos" > 0)`,
        },
        { name: "ck_notificaciones_mensaje", expression: `btrim("mensaje") <> ''` },
        { name: "ck_notificaciones_lectura", expression: `"leida_en" IS NULL OR "leida_en" >= "creado_en"` },
    ],
});
