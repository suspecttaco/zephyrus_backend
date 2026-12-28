import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen.
const PREVIOUS_DOMAIN_TYPES = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed', 'loan.registered', 'loan.payment_registered', 'loan.liquidated', 'investment.created', 'investment.contribution_registered', 'investment.return_registered', 'shopping_list.created', 'shopping_list.item_added', 'shopping_list.item_purchased', 'installment_purchase.charged', 'contact.created', 'contact.updated', 'contact.archived', 'contact.restored', 'contact.deleted', 'personal_debt.created', 'personal_debt.collected', 'personal_debt.settled', 'personal_debt.cancelled', 'personal_debt.installments_synced', 'household_debt.created', 'household_debt.collected', 'household_debt.settled', 'household_debt.cancelled', 'household_debt.disputed', 'household_debt.dispute_withdrawn', 'household_debt.dispute_resolved', 'recurring_payment.created', 'recurring_payment.updated', 'recurring_payment.deleted', 'user_preferences.updated', 'installment_purchase.rescheduled'`;
const NEW_TYPES = `'user.support_password_link_requested', 'user.support_password_link_failed', 'user.support_email_change_requested', 'user.support_email_change_confirmed', 'user.support_email_change_cancelled', 'user.support_email_change_applied', 'user.support_email_change_failed'`;
const SECURITY_ACTIONS = `'auth.login_succeeded', 'auth.login_failed', 'auth.login_throttled', 'auth.register_succeeded', 'auth.register_failed', 'access.denied', 'security.audit_suppressed', 'auth.refresh_reuse_detected', 'auth.refresh_throttled', 'auth.password_reset_requested', 'auth.password_reset_completed', 'auth.password_changed', 'auth.email_verified', 'auth.account_token_rejected', 'auth.password_change_failed', 'auth.account_email_throttled', 'auth.change_code_requested', 'auth.change_code_rejected', 'auth.account_deleted', 'auth.account_deletion_blocked', 'auth.google_linked', 'auth.google_unlinked', 'auth.google_rejected'`;
const PREVIOUS_PURPOSES = `'verify_email', 'reset_password', 'change_password', 'change_email', 'delete_account'`;
const NEW_PURPOSES = `'support_confirm_email', 'support_cancel_email'`;

async function replaceTypeChecks(queryRunner: QueryRunner, types: string): Promise<void> {
    await queryRunner.query(`ALTER TABLE "eventos_dominio" DROP CONSTRAINT "ck_eventos_dominio_tipo"`);
    await queryRunner.query(
        `ALTER TABLE "eventos_dominio" ADD CONSTRAINT "ck_eventos_dominio_tipo" CHECK ("tipo" IN (${types}))`,
    );
    await queryRunner.query(`ALTER TABLE "audit_logs" DROP CONSTRAINT "ck_audit_logs_accion"`);
    await queryRunner.query(
        `ALTER TABLE "audit_logs" ADD CONSTRAINT "ck_audit_logs_accion" CHECK ("accion" IN (${types}, ${SECURITY_ACTIONS}))`,
    );
}

async function replacePurposeCheck(queryRunner: QueryRunner, purposes: string): Promise<void> {
    await queryRunner.query(
        `ALTER TABLE "tokens_cuenta"
            DROP CONSTRAINT "ck_tokens_cuenta_purpose",
            ADD CONSTRAINT "ck_tokens_cuenta_purpose" CHECK ("purpose" IN (${purposes}))`,
    );
}

export class AccountSupport1793788980000 implements MigrationInterface {
    readonly name = "AccountSupport1793788980000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "solicitudes_soporte" (
                "id" uuid NOT NULL,
                "user_id" uuid NOT NULL,
                "requested_by" uuid NOT NULL,
                "kind" text NOT NULL,
                "status" text NOT NULL,
                "reason" character varying(500) NOT NULL,
                "previous_email" text NOT NULL,
                "new_email" text,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "expires_at" TIMESTAMP WITH TIME ZONE,
                "confirmed_at" TIMESTAMP WITH TIME ZONE,
                "notice_sent_at" TIMESTAMP WITH TIME ZONE,
                "applies_at" TIMESTAMP WITH TIME ZONE,
                "closed_at" TIMESTAMP WITH TIME ZONE,
                "cancelled_by" text,
                "failure_reason" text,
                "delivery_attempts" integer NOT NULL DEFAULT '0',
                "next_attempt_at" TIMESTAMP WITH TIME ZONE,
                "delivered_at" TIMESTAMP WITH TIME ZONE,
                "previous_notice_pending" boolean NOT NULL DEFAULT false,
                CONSTRAINT "pk_solicitudes_soporte" PRIMARY KEY ("id"),
                CONSTRAINT "fk_solicitudes_soporte_usuario" FOREIGN KEY ("user_id")
                    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_solicitudes_soporte_solicitante" FOREIGN KEY ("requested_by")
                    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_solicitudes_soporte_kind" CHECK ("kind" IN ('email_change', 'password_link')),
                CONSTRAINT "ck_solicitudes_soporte_status" CHECK ("status" IN ('PENDING', 'SENT', 'AWAITING_CONFIRMATION', 'SCHEDULED', 'APPLIED', 'CANCELLED', 'EXPIRED', 'FAILED')),
                CONSTRAINT "ck_solicitudes_soporte_cancelled_by" CHECK ("cancelled_by" IN ('ADMIN', 'USER', 'OLD_EMAIL')),
                CONSTRAINT "ck_solicitudes_soporte_failure" CHECK ("failure_reason" IN ('email_taken', 'account_changed', 'account_unavailable', 'requester_not_admin', 'notice_undeliverable', 'undeliverable'))
            )`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_solicitudes_soporte_abierta" ON "solicitudes_soporte" ("user_id")
                WHERE "status" IN ('AWAITING_CONFIRMATION', 'SCHEDULED')`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_solicitudes_soporte_usuario" ON "solicitudes_soporte" ("user_id", "created_at")`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_solicitudes_soporte_solicitante" ON "solicitudes_soporte" ("requested_by", "created_at")`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_solicitudes_soporte_creada" ON "solicitudes_soporte" ("created_at", "id")`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_solicitudes_soporte_pendientes" ON "solicitudes_soporte" ("next_attempt_at") WHERE "next_attempt_at" IS NOT NULL`,
        );
        await queryRunner.query(
            `CREATE TRIGGER "tr_solicitudes_soporte_cuenta_viva" BEFORE INSERT ON "solicitudes_soporte"
            FOR EACH ROW EXECUTE FUNCTION "rechaza_cuenta_eliminada"('user_id')`,
        );
        await replacePurposeCheck(queryRunner, `${PREVIOUS_PURPOSES}, ${NEW_PURPOSES}`);
        await replaceTypeChecks(queryRunner, `${PREVIOUS_DOMAIN_TYPES}, ${NEW_TYPES}`);
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "eventos_dominio" DISABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`DELETE FROM "eventos_dominio" WHERE "tipo" IN (${NEW_TYPES})`);
        await queryRunner.query(`ALTER TABLE "eventos_dominio" ENABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`ALTER TABLE "audit_logs" DISABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DELETE FROM "audit_logs" WHERE "accion" IN (${NEW_TYPES})`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ENABLE TRIGGER "tr_audit_logs_inmutable"`);
        await replaceTypeChecks(queryRunner, PREVIOUS_DOMAIN_TYPES);
        await queryRunner.query(`DELETE FROM "tokens_cuenta" WHERE "purpose" IN (${NEW_PURPOSES})`);
        await replacePurposeCheck(queryRunner, PREVIOUS_PURPOSES);
        await queryRunner.query(`DROP TABLE "solicitudes_soporte"`);
    }
}
