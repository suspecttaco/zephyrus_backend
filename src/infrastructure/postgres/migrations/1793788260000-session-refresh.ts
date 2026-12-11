import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen.
const PREVIOUS_SECURITY_ACTIONS = `'auth.login_succeeded', 'auth.login_failed', 'auth.login_throttled', 'auth.register_succeeded', 'auth.register_failed', 'access.denied', 'security.audit_suppressed'`;
const REFRESH_ACTIONS = `'auth.refresh_reuse_detected', 'auth.refresh_throttled'`;
const SECURITY_ACTIONS = `${PREVIOUS_SECURITY_ACTIONS}, ${REFRESH_ACTIONS}`;
const DOMAIN_ACTIONS = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed', 'loan.registered', 'loan.payment_registered', 'loan.liquidated', 'investment.created', 'investment.contribution_registered', 'investment.return_registered', 'shopping_list.created', 'shopping_list.item_added', 'shopping_list.item_purchased', 'installment_purchase.charged', 'contact.created', 'contact.updated', 'contact.archived', 'contact.restored', 'contact.deleted', 'personal_debt.created', 'personal_debt.collected', 'personal_debt.settled', 'personal_debt.cancelled', 'personal_debt.installments_synced', 'household_debt.created', 'household_debt.collected', 'household_debt.settled', 'household_debt.cancelled', 'household_debt.disputed', 'household_debt.dispute_withdrawn', 'household_debt.dispute_resolved', 'recurring_payment.created', 'recurring_payment.updated', 'recurring_payment.deleted'`;

function auditChecks(actions: string, security: string, failure: string, throttled: string): string {
    return `ALTER TABLE "audit_logs"
        ADD CONSTRAINT "ck_audit_logs_accion" CHECK ("accion" IN (${DOMAIN_ACTIONS}, ${actions})),
        ADD CONSTRAINT "ck_audit_logs_accion_resultado" CHECK (
            ("accion" IN ('auth.login_succeeded', 'auth.register_succeeded') AND "resultado" = 'success')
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

export class SessionRefresh1793788260000 implements MigrationInterface {
    readonly name = "SessionRefresh1793788260000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "sesiones_refresco" (
                "id" uuid NOT NULL,
                "family_id" uuid NOT NULL,
                "user_id" uuid NOT NULL,
                "token_hash" character(64) NOT NULL,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "family_started_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "used_at" TIMESTAMP WITH TIME ZONE,
                "parent_id" uuid,
                "revoked_at" TIMESTAMP WITH TIME ZONE,
                "revoked_reason" text,
                "access_token_id" uuid NOT NULL,
                "access_expires_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_sesiones_refresco" PRIMARY KEY ("id"),
                CONSTRAINT "uq_sesiones_refresco_hash" UNIQUE ("token_hash"),
                CONSTRAINT "fk_sesiones_refresco_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
                CONSTRAINT "fk_sesiones_refresco_parent" FOREIGN KEY ("parent_id") REFERENCES "sesiones_refresco"("id") ON DELETE SET NULL ON UPDATE NO ACTION,
                CONSTRAINT "ck_sesiones_refresco_hash" CHECK ("token_hash" ~ '^[0-9a-f]{64}$'),
                CONSTRAINT "ck_sesiones_refresco_reason" CHECK ("revoked_reason" IS NULL OR "revoked_reason" IN ('logout', 'reuse', 'evicted', 'user_deleted', 'admin')),
                CONSTRAINT "ck_sesiones_refresco_revoked" CHECK (("revoked_at" IS NULL) = ("revoked_reason" IS NULL)),
                CONSTRAINT "ck_sesiones_refresco_expiry" CHECK ("expires_at" > "created_at" AND "expires_at" <= "family_started_at" + interval '366 days')
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_sesiones_refresco_user" ON "sesiones_refresco" ("user_id")`);
        await queryRunner.query(`CREATE INDEX "ix_sesiones_refresco_family" ON "sesiones_refresco" ("family_id")`);
        await queryRunner.query(`CREATE INDEX "ix_sesiones_refresco_expires" ON "sesiones_refresco" ("expires_at")`);
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_sesiones_refresco_parent" ON "sesiones_refresco" ("parent_id") WHERE "parent_id" IS NOT NULL`,
        );

        await queryRunner.query(DROP_AUDIT_CHECKS);
        await queryRunner.query(
            auditChecks(
                SECURITY_ACTIONS,
                SECURITY_ACTIONS,
                `'auth.login_failed', 'auth.register_failed', 'auth.refresh_reuse_detected'`,
                `'auth.login_throttled', 'auth.refresh_throttled'`,
            ),
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        // Las filas con las acciones nuevas se borran antes de restaurar los CHECK (no las admitirían); es una
        // reversión de esquema de desarrollo y el trigger de inmutabilidad se rehabilita en cuanto termina el borrado.
        await queryRunner.query(`ALTER TABLE "audit_logs" DISABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DELETE FROM "audit_logs" WHERE "accion" IN (${REFRESH_ACTIONS})`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ENABLE TRIGGER "tr_audit_logs_inmutable"`);

        await queryRunner.query(DROP_AUDIT_CHECKS);
        await queryRunner.query(
            auditChecks(
                PREVIOUS_SECURITY_ACTIONS,
                PREVIOUS_SECURITY_ACTIONS,
                `'auth.login_failed', 'auth.register_failed'`,
                `'auth.login_throttled'`,
            ),
        );

        await queryRunner.query(`DROP INDEX "uq_sesiones_refresco_parent"`);
        await queryRunner.query(`DROP TABLE "sesiones_refresco"`);
    }
}
