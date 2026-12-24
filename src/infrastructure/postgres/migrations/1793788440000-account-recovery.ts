import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen.
const PREVIOUS_SUCCESS = `'auth.login_succeeded', 'auth.register_succeeded'`;
const PREVIOUS_FAILURE = `'auth.login_failed', 'auth.register_failed', 'auth.refresh_reuse_detected'`;
const PREVIOUS_THROTTLED = `'auth.login_throttled', 'auth.refresh_throttled'`;
const NEW_SUCCESS = `'auth.password_reset_requested', 'auth.password_reset_completed', 'auth.password_changed', 'auth.email_verified'`;
const NEW_FAILURE = `'auth.account_token_rejected', 'auth.password_change_failed'`;
const NEW_THROTTLED = `'auth.account_email_throttled'`;
const NEW_ACTIONS = `${NEW_SUCCESS}, ${NEW_FAILURE}, ${NEW_THROTTLED}`;
// El orden es el del catálogo del código: la detección de deriva compara el texto de cada CHECK.
const PREVIOUS_SECURITY = `'auth.login_succeeded', 'auth.login_failed', 'auth.login_throttled', 'auth.register_succeeded', 'auth.register_failed', 'access.denied', 'security.audit_suppressed', 'auth.refresh_reuse_detected', 'auth.refresh_throttled'`;
const DOMAIN_ACTIONS = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed', 'loan.registered', 'loan.payment_registered', 'loan.liquidated', 'investment.created', 'investment.contribution_registered', 'investment.return_registered', 'shopping_list.created', 'shopping_list.item_added', 'shopping_list.item_purchased', 'installment_purchase.charged', 'contact.created', 'contact.updated', 'contact.archived', 'contact.restored', 'contact.deleted', 'personal_debt.created', 'personal_debt.collected', 'personal_debt.settled', 'personal_debt.cancelled', 'personal_debt.installments_synced', 'household_debt.created', 'household_debt.collected', 'household_debt.settled', 'household_debt.cancelled', 'household_debt.disputed', 'household_debt.dispute_withdrawn', 'household_debt.dispute_resolved', 'recurring_payment.created', 'recurring_payment.updated', 'recurring_payment.deleted', 'user_preferences.updated'`;

const SESSION_REASONS = `'logout', 'reuse', 'evicted', 'user_deleted', 'admin'`;
const NEW_SESSION_REASONS = `'password_reset', 'password_changed'`;

function auditChecks(security: string, success: string, failure: string, throttled: string): string {
    return `ALTER TABLE "audit_logs"
        ADD CONSTRAINT "ck_audit_logs_accion" CHECK ("accion" IN (${DOMAIN_ACTIONS}, ${security})),
        ADD CONSTRAINT "ck_audit_logs_accion_resultado" CHECK (
            ("accion" IN (${success}) AND "resultado" = 'success')
            OR ("accion" IN (${failure}) AND "resultado" = 'failure')
            OR ("accion" IN ('access.denied') AND "resultado" = 'denied')
            OR ("accion" IN (${throttled}) AND "resultado" = 'throttled')
            OR ("accion" IN ('security.audit_suppressed') AND "resultado" = 'suppressed')
            OR ("accion" NOT IN (${security}) AND "resultado" = 'success')),
        ADD CONSTRAINT "ck_audit_logs_forma" CHECK (
            ("accion" NOT IN (${security})
                AND "evento_id" IS NOT NULL AND "entidad_id" IS NOT NULL AND "actor_id" IS NOT NULL
                AND "motivo" IS NULL AND "recurso" IS NULL AND "sujeto" IS NULL)
            OR ("accion" IN (${security})
                AND "evento_id" IS NULL AND "grupo_id" IS NULL AND "antes" IS NULL AND "despues" IS NULL))`;
}

const DROP_AUDIT_CHECKS = `ALTER TABLE "audit_logs"
    DROP CONSTRAINT "ck_audit_logs_forma",
    DROP CONSTRAINT "ck_audit_logs_accion_resultado",
    DROP CONSTRAINT "ck_audit_logs_accion"`;

function sessionReasonCheck(reasons: string): string {
    return `ALTER TABLE "sesiones_refresco"
        DROP CONSTRAINT "ck_sesiones_refresco_reason",
        ADD CONSTRAINT "ck_sesiones_refresco_reason" CHECK ("revoked_reason" IS NULL OR "revoked_reason" IN (${reasons}))`;
}

export class AccountRecovery1793788440000 implements MigrationInterface {
    readonly name = "AccountRecovery1793788440000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "users"
                ADD COLUMN "email_verified_at" TIMESTAMP WITH TIME ZONE,
                ADD COLUMN "credentials_changed_at" TIMESTAMP WITH TIME ZONE`,
        );
        await queryRunner.query(
            `CREATE TABLE "tokens_cuenta" (
                "id" uuid NOT NULL,
                "user_id" uuid NOT NULL,
                "purpose" text NOT NULL,
                "token_hash" character(64) NOT NULL,
                "email" text NOT NULL,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "used_at" TIMESTAMP WITH TIME ZONE,
                CONSTRAINT "pk_tokens_cuenta" PRIMARY KEY ("id"),
                CONSTRAINT "uq_tokens_cuenta_hash" UNIQUE ("token_hash"),
                CONSTRAINT "fk_tokens_cuenta_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
                CONSTRAINT "ck_tokens_cuenta_hash" CHECK ("token_hash" ~ '^[0-9a-f]{64}$'),
                CONSTRAINT "ck_tokens_cuenta_purpose" CHECK ("purpose" IN ('verify_email', 'reset_password'))
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_tokens_cuenta_user" ON "tokens_cuenta" ("user_id")`);
        await queryRunner.query(`CREATE INDEX "ix_tokens_cuenta_expires" ON "tokens_cuenta" ("expires_at")`);

        await queryRunner.query(sessionReasonCheck(`${SESSION_REASONS}, ${NEW_SESSION_REASONS}`));

        await queryRunner.query(DROP_AUDIT_CHECKS);
        await queryRunner.query(
            auditChecks(
                `${PREVIOUS_SECURITY}, ${NEW_ACTIONS}`,
                `${PREVIOUS_SUCCESS}, ${NEW_SUCCESS}`,
                `${PREVIOUS_FAILURE}, ${NEW_FAILURE}`,
                `${PREVIOUS_THROTTLED}, ${NEW_THROTTLED}`,
            ),
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        // Reversión de esquema: las filas que los CHECK anteriores no admiten se borran (bitácora) o se reetiquetan.
        await queryRunner.query(`ALTER TABLE "audit_logs" DISABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DELETE FROM "audit_logs" WHERE "accion" IN (${NEW_ACTIONS})`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ENABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(DROP_AUDIT_CHECKS);
        await queryRunner.query(auditChecks(PREVIOUS_SECURITY, PREVIOUS_SUCCESS, PREVIOUS_FAILURE, PREVIOUS_THROTTLED));

        await queryRunner.query(
            `UPDATE "sesiones_refresco" SET "revoked_reason" = 'admin' WHERE "revoked_reason" IN (${NEW_SESSION_REASONS})`,
        );
        await queryRunner.query(sessionReasonCheck(SESSION_REASONS));

        await queryRunner.query(`DROP TABLE "tokens_cuenta"`);
        await queryRunner.query(
            `ALTER TABLE "users" DROP COLUMN "credentials_changed_at", DROP COLUMN "email_verified_at"`,
        );
    }
}
