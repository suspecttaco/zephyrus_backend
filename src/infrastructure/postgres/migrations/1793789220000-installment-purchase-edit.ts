import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen.
const PREVIOUS_DOMAIN_TYPES = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed', 'loan.registered', 'loan.payment_registered', 'loan.liquidated', 'investment.created', 'investment.contribution_registered', 'investment.return_registered', 'shopping_list.created', 'shopping_list.item_added', 'shopping_list.item_purchased', 'installment_purchase.charged', 'contact.created', 'contact.updated', 'contact.archived', 'contact.restored', 'contact.deleted', 'personal_debt.created', 'personal_debt.collected', 'personal_debt.settled', 'personal_debt.cancelled', 'personal_debt.installments_synced', 'personal_debt.due_date_changed', 'household_debt.created', 'household_debt.collected', 'household_debt.settled', 'household_debt.cancelled', 'household_debt.disputed', 'household_debt.dispute_withdrawn', 'household_debt.dispute_resolved', 'household_debt.due_date_changed', 'recurring_payment.created', 'recurring_payment.updated', 'recurring_payment.deleted', 'user_preferences.updated', 'installment_purchase.rescheduled', 'user.support_password_link_requested', 'user.support_password_link_failed', 'user.support_email_change_requested', 'user.support_email_change_confirmed', 'user.support_email_change_cancelled', 'user.support_email_change_applied', 'user.support_email_change_failed'`;
const NEW_DOMAIN_TYPES = `'installment_purchase.updated'`;
// El orden es el del catálogo: el detector de deriva compara el texto del CHECK.
const DOMAIN_TYPES = `${PREVIOUS_DOMAIN_TYPES}, ${NEW_DOMAIN_TYPES}`;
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

export class InstallmentPurchaseEdit1793789220000 implements MigrationInterface {
    readonly name = "InstallmentPurchaseEdit1793789220000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "installment_purchases" ADD COLUMN "category" text`);
        await queryRunner.query(`ALTER TABLE "installment_purchases" ADD COLUMN "categoria_propia_id" uuid`);
        await queryRunner.query(
            `ALTER TABLE "installment_purchases" ADD CONSTRAINT "fk_installment_purchases_categoria_propia" FOREIGN KEY ("categoria_propia_id")
                REFERENCES "categorias_propias" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "installment_purchases" ADD CONSTRAINT "ck_installment_purchases_category" CHECK ("category" IS NULL OR "category" IN ('GROCERIES', 'RENT', 'TRANSPORT', 'UTILITIES', 'ENTERTAINMENT', 'OTHER'))`,
        );
        await queryRunner.query(
            `ALTER TABLE "installment_purchases" ADD CONSTRAINT "ck_installment_purchases_categoria_propia" CHECK ("categoria_propia_id" IS NULL OR ("category" IS NOT NULL AND "category" = 'OTHER'))`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_installment_purchases_categoria_propia" ON "installment_purchases" ("categoria_propia_id") WHERE "categoria_propia_id" IS NOT NULL`,
        );
        await replaceEventChecks(queryRunner, DOMAIN_TYPES);
    }

    // Revertir borra los eventos de edición: el esquema anterior no los representa. Los movimientos conservan su categoría.
    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "eventos_dominio" DISABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`DELETE FROM "eventos_dominio" WHERE "tipo" IN (${NEW_DOMAIN_TYPES})`);
        await queryRunner.query(`ALTER TABLE "eventos_dominio" ENABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`ALTER TABLE "audit_logs" DISABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DELETE FROM "audit_logs" WHERE "accion" IN (${NEW_DOMAIN_TYPES})`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ENABLE TRIGGER "tr_audit_logs_inmutable"`);
        await replaceEventChecks(queryRunner, PREVIOUS_DOMAIN_TYPES);
        // Borrar la columna arrastra su clave foránea, su índice y el CHECK.
        await queryRunner.query(`ALTER TABLE "installment_purchases" DROP COLUMN "categoria_propia_id"`);
        await queryRunner.query(`ALTER TABLE "installment_purchases" DROP COLUMN "category"`);
    }
}
