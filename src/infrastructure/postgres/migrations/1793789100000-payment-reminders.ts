import type { MigrationInterface, QueryRunner } from "typeorm";

const SETTLEMENT_TYPES = `'SETTLEMENT_CREATED', 'SETTLEMENT_NOTIFIED', 'SETTLEMENT_PAYMENT_DECLARED', 'SETTLEMENT_PAYMENT_REJECTED', 'SETTLEMENT_VERIFIED', 'SETTLEMENT_CANCELLED'`;
const DEBT_TYPES = `'HOUSEHOLD_DEBT_CREATED', 'HOUSEHOLD_DEBT_COLLECTED', 'HOUSEHOLD_DEBT_DISPUTED', 'HOUSEHOLD_DEBT_DISPUTE_WITHDRAWN', 'HOUSEHOLD_DEBT_DISPUTE_RESOLVED', 'HOUSEHOLD_DEBT_CANCELLED', 'HOUSEHOLD_DEBT_SETTLED'`;
const REMINDER_TYPES = `'CARD_PAYMENT_REMINDER', 'INSTALLMENT_CHARGE_REMINDER', 'RECURRING_PAYMENT_REMINDER', 'DEBT_PAYMENT_REMINDER', 'DEBT_COLLECTION_REMINDER'`;
const PREVIOUS_TYPES = `${SETTLEMENT_TYPES}, 'CARD_CUTOFF_REMINDER', ${DEBT_TYPES}`;

const CARD_CUTOFF = `"tipo" = 'CARD_CUTOFF_REMINDER' AND "cuenta_id" IS NOT NULL AND "fecha_corte" IS NOT NULL AND "liquidacion_id" IS NULL AND "grupo_id" IS NULL AND "historial_id" IS NULL AND "actor_id" IS NULL AND "deuda_hogar_id" IS NULL AND "clave_origen" IS NULL`;
const HOUSEHOLD_DEBT = `"tipo" IN (${DEBT_TYPES}) AND "deuda_hogar_id" IS NOT NULL AND "clave_origen" IS NOT NULL AND "grupo_id" IS NOT NULL AND "actor_id" IS NOT NULL AND "cuenta_id" IS NULL AND "fecha_corte" IS NULL AND "liquidacion_id" IS NULL AND "historial_id" IS NULL`;
const SETTLEMENT = `"cuenta_id" IS NULL AND "fecha_corte" IS NULL AND "deuda_hogar_id" IS NULL AND "clave_origen" IS NULL AND "liquidacion_id" IS NOT NULL AND "grupo_id" IS NOT NULL AND "historial_id" IS NOT NULL AND "actor_id" IS NOT NULL`;

const NO_REMINDER_COLUMNS = `"fecha_vencimiento" IS NULL AND "pago_recurrente_id" IS NULL AND "deuda_personal_id" IS NULL`;
const REMINDER_COMMON = `"fecha_vencimiento" IS NOT NULL AND "clave_origen" IS NOT NULL AND "liquidacion_id" IS NULL AND "historial_id" IS NULL AND "actor_id" IS NULL AND "fecha_corte" IS NULL`;
const HOUSEHOLD_SOURCE = `"deuda_hogar_id" IS NOT NULL AND "grupo_id" IS NOT NULL AND "cuenta_id" IS NULL AND "pago_recurrente_id" IS NULL AND "deuda_personal_id" IS NULL`;

const PREVIOUS_ORIGIN = `(${CARD_CUTOFF}) OR (${HOUSEHOLD_DEBT}) OR ("tipo" <> 'CARD_CUTOFF_REMINDER' AND "tipo" NOT IN (${DEBT_TYPES}) AND ${SETTLEMENT})`;

const ORIGIN = [
    `(${CARD_CUTOFF} AND ${NO_REMINDER_COLUMNS})`,
    `(${HOUSEHOLD_DEBT} AND ${NO_REMINDER_COLUMNS})`,
    `("tipo" <> 'CARD_CUTOFF_REMINDER' AND "tipo" NOT IN (${DEBT_TYPES}, ${REMINDER_TYPES}) AND ${SETTLEMENT} AND ${NO_REMINDER_COLUMNS})`,
    `("tipo" IN ('CARD_PAYMENT_REMINDER', 'INSTALLMENT_CHARGE_REMINDER') AND ${REMINDER_COMMON} AND "cuenta_id" IS NOT NULL AND "pago_recurrente_id" IS NULL AND "deuda_personal_id" IS NULL AND "deuda_hogar_id" IS NULL AND "grupo_id" IS NULL)`,
    `("tipo" = 'RECURRING_PAYMENT_REMINDER' AND ${REMINDER_COMMON} AND "cuenta_id" IS NOT NULL AND "pago_recurrente_id" IS NOT NULL AND "deuda_personal_id" IS NULL AND "deuda_hogar_id" IS NULL AND "grupo_id" IS NULL)`,
    `("tipo" IN ('DEBT_PAYMENT_REMINDER', 'DEBT_COLLECTION_REMINDER') AND ${REMINDER_COMMON} AND ${HOUSEHOLD_SOURCE})`,
    `("tipo" = 'DEBT_COLLECTION_REMINDER' AND ${REMINDER_COMMON} AND "deuda_personal_id" IS NOT NULL AND "deuda_hogar_id" IS NULL AND "grupo_id" IS NULL AND "cuenta_id" IS NULL AND "pago_recurrente_id" IS NULL)`,
].join(" OR ");

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen.
const PREVIOUS_DOMAIN_TYPES = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed', 'loan.registered', 'loan.payment_registered', 'loan.liquidated', 'investment.created', 'investment.contribution_registered', 'investment.return_registered', 'shopping_list.created', 'shopping_list.item_added', 'shopping_list.item_purchased', 'installment_purchase.charged', 'contact.created', 'contact.updated', 'contact.archived', 'contact.restored', 'contact.deleted', 'personal_debt.created', 'personal_debt.collected', 'personal_debt.settled', 'personal_debt.cancelled', 'personal_debt.installments_synced', 'household_debt.created', 'household_debt.collected', 'household_debt.settled', 'household_debt.cancelled', 'household_debt.disputed', 'household_debt.dispute_withdrawn', 'household_debt.dispute_resolved', 'recurring_payment.created', 'recurring_payment.updated', 'recurring_payment.deleted', 'user_preferences.updated', 'installment_purchase.rescheduled', 'user.support_password_link_requested', 'user.support_password_link_failed', 'user.support_email_change_requested', 'user.support_email_change_confirmed', 'user.support_email_change_cancelled', 'user.support_email_change_applied', 'user.support_email_change_failed'`;
const NEW_DOMAIN_TYPES = `'personal_debt.due_date_changed', 'household_debt.due_date_changed'`;
// El orden es el del catálogo: el detector de deriva compara el texto del CHECK.
const DOMAIN_TYPES = PREVIOUS_DOMAIN_TYPES.replace(
    "'personal_debt.installments_synced'",
    "$&, 'personal_debt.due_date_changed'",
).replace("'household_debt.dispute_resolved'", "$&, 'household_debt.due_date_changed'");
const SECURITY_ACTIONS = `'auth.login_succeeded', 'auth.login_failed', 'auth.login_throttled', 'auth.register_succeeded', 'auth.register_failed', 'access.denied', 'security.audit_suppressed', 'auth.refresh_reuse_detected', 'auth.refresh_throttled', 'auth.password_reset_requested', 'auth.password_reset_completed', 'auth.password_changed', 'auth.email_verified', 'auth.account_token_rejected', 'auth.password_change_failed', 'auth.account_email_throttled', 'auth.change_code_requested', 'auth.change_code_rejected', 'auth.account_deleted', 'auth.account_deletion_blocked', 'auth.google_linked', 'auth.google_unlinked', 'auth.google_rejected'`;

async function replaceEventChecks(queryRunner: QueryRunner, types: string): Promise<void> {
    await queryRunner.query(`ALTER TABLE "eventos_dominio" DROP CONSTRAINT "ck_eventos_dominio_tipo"`);
    await queryRunner.query(
        `ALTER TABLE "eventos_dominio" ADD CONSTRAINT "ck_eventos_dominio_tipo" CHECK ("tipo" IN (${types}))`,
    );
    await queryRunner.query(`ALTER TABLE "audit_logs" DROP CONSTRAINT "ck_audit_logs_accion"`);
    await queryRunner.query(
        `ALTER TABLE "audit_logs" ADD CONSTRAINT "ck_audit_logs_accion" CHECK ("accion" IN (${types}, ${SECURITY_ACTIONS}))`,
    );
}

async function replaceChecks(queryRunner: QueryRunner, types: string, origin: string): Promise<void> {
    await queryRunner.query(
        `ALTER TABLE "notificaciones" DROP CONSTRAINT "ck_notificaciones_origen", DROP CONSTRAINT "ck_notificaciones_tipo"`,
    );
    await queryRunner.query(
        `ALTER TABLE "notificaciones"
            ADD CONSTRAINT "ck_notificaciones_tipo" CHECK ("tipo" IN (${types})),
            ADD CONSTRAINT "ck_notificaciones_origen" CHECK (${origin})`,
    );
}

// Las columnas nuevas de la bandeja no llevan clave foránea: borrar la tarjeta, el pago o la deuda no la toca.
export class PaymentReminders1793789100000 implements MigrationInterface {
    readonly name = "PaymentReminders1793789100000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "notificaciones" ADD COLUMN "fecha_vencimiento" date`);
        await queryRunner.query(`ALTER TABLE "notificaciones" ADD COLUMN "pago_recurrente_id" uuid`);
        await queryRunner.query(`ALTER TABLE "notificaciones" ADD COLUMN "deuda_personal_id" uuid`);
        await replaceChecks(queryRunner, `${PREVIOUS_TYPES}, ${REMINDER_TYPES}`, ORIGIN);
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_notificaciones_recordatorio" ON "notificaciones" ("usuario_id", "clave_origen") WHERE "fecha_vencimiento" IS NOT NULL`,
        );
        await queryRunner.query(`ALTER TABLE "deudas_personales" ADD COLUMN "fecha_vencimiento" date`);
        await queryRunner.query(`ALTER TABLE "deudas_hogar" ADD COLUMN "fecha_vencimiento" date`);
        await replaceEventChecks(queryRunner, DOMAIN_TYPES);
    }

    // Revertir borra los recordatorios emitidos y los eventos de cambio de fecha: el esquema anterior no los representa.
    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "eventos_dominio" DISABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`DELETE FROM "eventos_dominio" WHERE "tipo" IN (${NEW_DOMAIN_TYPES})`);
        await queryRunner.query(`ALTER TABLE "eventos_dominio" ENABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`ALTER TABLE "audit_logs" DISABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DELETE FROM "audit_logs" WHERE "accion" IN (${NEW_DOMAIN_TYPES})`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ENABLE TRIGGER "tr_audit_logs_inmutable"`);
        await replaceEventChecks(queryRunner, PREVIOUS_DOMAIN_TYPES);
        await queryRunner.query(`ALTER TABLE "deudas_hogar" DROP COLUMN "fecha_vencimiento"`);
        await queryRunner.query(`ALTER TABLE "deudas_personales" DROP COLUMN "fecha_vencimiento"`);
        await queryRunner.query(`DROP INDEX "uq_notificaciones_recordatorio"`);
        await queryRunner.query(`DELETE FROM "notificaciones" WHERE "tipo" IN (${REMINDER_TYPES})`);
        await replaceChecks(queryRunner, PREVIOUS_TYPES, PREVIOUS_ORIGIN);
        await queryRunner.query(`ALTER TABLE "notificaciones" DROP COLUMN "deuda_personal_id"`);
        await queryRunner.query(`ALTER TABLE "notificaciones" DROP COLUMN "pago_recurrente_id"`);
        await queryRunner.query(`ALTER TABLE "notificaciones" DROP COLUMN "fecha_vencimiento"`);
    }
}
