import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen.
const PREVIOUS_DOMAIN_TYPES = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed', 'loan.registered', 'loan.payment_registered', 'loan.liquidated', 'investment.created', 'investment.contribution_registered', 'investment.return_registered', 'shopping_list.created', 'shopping_list.item_added', 'shopping_list.item_purchased'`;
const CHARGED_TYPE = `'installment_purchase.charged'`;
const SECURITY_ACTIONS = `'auth.login_succeeded', 'auth.login_failed', 'auth.login_throttled', 'auth.register_succeeded', 'auth.register_failed', 'access.denied', 'security.audit_suppressed'`;

async function replaceEventChecks(queryRunner: QueryRunner, types: string): Promise<void> {
    await queryRunner.query(`ALTER TABLE "eventos_dominio" DROP CONSTRAINT "ck_eventos_dominio_tipo"`);
    await queryRunner.query(
        `ALTER TABLE "eventos_dominio" ADD CONSTRAINT "ck_eventos_dominio_tipo" CHECK ("tipo" IN (${types}))`,
    );
}

async function replaceAuditChecks(queryRunner: QueryRunner, actions: string): Promise<void> {
    await queryRunner.query(`ALTER TABLE "audit_logs" DROP CONSTRAINT "ck_audit_logs_accion"`);
    await queryRunner.query(
        `ALTER TABLE "audit_logs" ADD CONSTRAINT "ck_audit_logs_accion" CHECK ("accion" IN (${actions}, ${SECURITY_ACTIONS}))`,
    );
}

export class InstallmentsAutoCharge1793787780000 implements MigrationInterface {
    readonly name = "InstallmentsAutoCharge1793787780000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "accounts" ADD COLUMN "installment_reserved_cents" bigint NOT NULL DEFAULT '0'`,
        );
        await queryRunner.query(`ALTER TABLE "accounts" ADD COLUMN "cut_off_day_purchase_cycle" varchar(7)`);
        await queryRunner.query(
            `ALTER TABLE "installment_purchases" ADD COLUMN "charge_day" smallint, ADD COLUMN "next_charge_date" date`,
        );
        await queryRunner.query(`ALTER TABLE "movements" ADD COLUMN "installment_number" integer`);

        // Solo se reserva lo que falta: lo pagado o adelantado ya está en el saldo.
        await queryRunner.query(
            `UPDATE "accounts" SET "installment_reserved_cents" = "pending"."reserved"
             FROM (
                 SELECT "account_id", SUM("monthly_payment_cents" * ("total_installments" - "paid_installments" - "advanced_installments")) AS "reserved"
                 FROM "installment_purchases" WHERE "active" GROUP BY "account_id"
             ) AS "pending"
             WHERE "accounts"."id" = "pending"."account_id"`,
        );
        await queryRunner.query(`UPDATE "accounts" SET "cut_off_day_purchase_cycle" = 'NEXT' WHERE "type" = 'CREDIT'`);
        await queryRunner.query(
            `UPDATE "installment_purchases" AS "p" SET "charge_day" = COALESCE(
                 (SELECT "a"."cut_off_day" FROM "accounts" AS "a" WHERE "a"."id" = "p"."account_id"),
                 EXTRACT(DAY FROM ("p"."start_date" AT TIME ZONE 'America/Mexico_City'))::smallint)`,
        );
        await queryRunner.query(`ALTER TABLE "installment_purchases" ALTER COLUMN "charge_day" SET NOT NULL`);

        await queryRunner.query(
            `ALTER TABLE "accounts" ADD CONSTRAINT "ck_accounts_installment_reserved" CHECK ("installment_reserved_cents" >= 0)`,
        );
        await queryRunner.query(
            `ALTER TABLE "accounts" ADD CONSTRAINT "ck_accounts_installment_reserved_credit" CHECK ("type" = 'CREDIT' OR "installment_reserved_cents" = 0)`,
        );
        await queryRunner.query(
            `ALTER TABLE "accounts" ADD CONSTRAINT "ck_accounts_purchase_cycle" CHECK ("cut_off_day_purchase_cycle" IS NULL OR "cut_off_day_purchase_cycle" IN ('NEXT', 'CLOSING'))`,
        );
        await queryRunner.query(
            `ALTER TABLE "accounts" ADD CONSTRAINT "ck_accounts_purchase_cycle_credit" CHECK ("cut_off_day_purchase_cycle" IS NULL OR "type" = 'CREDIT')`,
        );
        await queryRunner.query(
            `ALTER TABLE "accounts" ADD CONSTRAINT "ck_accounts_purchase_cycle_closing" CHECK ("cut_off_day_purchase_cycle" IS DISTINCT FROM 'CLOSING' OR "cut_off_day" IS NOT NULL)`,
        );
        // Un cargo vencido nunca debe fallar: una tarjeta que ya excedía el límite por la reserva (D9) no puede bloquearlo.
        await queryRunner.query(`ALTER TABLE "accounts" DROP CONSTRAINT "ck_accounts_credit_used"`);
        await queryRunner.query(
            `ALTER TABLE "installment_purchases" ADD CONSTRAINT "ck_installment_purchases_charge_day" CHECK ("charge_day" BETWEEN 1 AND 31)`,
        );
        await queryRunner.query(
            `ALTER TABLE "movements" ADD CONSTRAINT "ck_movements_installment_number" CHECK ("installment_number" IS NULL OR ("installment_number" >= 1 AND "installment_purchase_id" IS NOT NULL))`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_movements_installment_number" ON "movements" ("installment_purchase_id", "installment_number") WHERE "installment_number" IS NOT NULL`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_installment_purchases_next_charge" ON "installment_purchases" ("next_charge_date") WHERE "active"`,
        );

        await replaceEventChecks(queryRunner, `${PREVIOUS_DOMAIN_TYPES}, ${CHARGED_TYPE}`);
        await replaceAuditChecks(queryRunner, `${PREVIOUS_DOMAIN_TYPES}, ${CHARGED_TYPE}`);
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        // Los eventos de cargo se borran antes de restaurar los CHECK (no los admitirían); los triggers de
        // inmutabilidad se rehabilitan en cuanto termina el borrado.
        await queryRunner.query(`ALTER TABLE "eventos_dominio" DISABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`DELETE FROM "eventos_dominio" WHERE "tipo" = 'installment_purchase.charged'`);
        await queryRunner.query(`ALTER TABLE "eventos_dominio" ENABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`ALTER TABLE "audit_logs" DISABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DELETE FROM "audit_logs" WHERE "accion" = 'installment_purchase.charged'`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ENABLE TRIGGER "tr_audit_logs_inmutable"`);
        await replaceAuditChecks(queryRunner, PREVIOUS_DOMAIN_TYPES);
        await replaceEventChecks(queryRunner, PREVIOUS_DOMAIN_TYPES);

        await queryRunner.query(`DROP INDEX "ix_installment_purchases_next_charge"`);
        await queryRunner.query(`DROP INDEX "uq_movements_installment_number"`);
        await queryRunner.query(`ALTER TABLE "movements" DROP CONSTRAINT "ck_movements_installment_number"`);
        await queryRunner.query(
            `ALTER TABLE "installment_purchases" DROP CONSTRAINT "ck_installment_purchases_charge_day"`,
        );
        // Falla si tras el up una tarjeta quedó con saldo > límite (un cargo vencido puede producirlo, caso D9): hay que
        // saldar o ajustar esas filas antes de revertir, porque el CHECK restaurado no admite ese estado.
        await queryRunner.query(
            `ALTER TABLE "accounts" ADD CONSTRAINT "ck_accounts_credit_used" CHECK ("type" <> 'CREDIT' OR "balance_cents" <= "credit_limit_cents")`,
        );
        await queryRunner.query(`ALTER TABLE "accounts" DROP CONSTRAINT "ck_accounts_purchase_cycle_closing"`);
        await queryRunner.query(`ALTER TABLE "accounts" DROP CONSTRAINT "ck_accounts_purchase_cycle_credit"`);
        await queryRunner.query(`ALTER TABLE "accounts" DROP CONSTRAINT "ck_accounts_purchase_cycle"`);
        await queryRunner.query(`ALTER TABLE "accounts" DROP CONSTRAINT "ck_accounts_installment_reserved_credit"`);
        await queryRunner.query(`ALTER TABLE "accounts" DROP CONSTRAINT "ck_accounts_installment_reserved"`);
        await queryRunner.query(`ALTER TABLE "movements" DROP COLUMN "installment_number"`);
        await queryRunner.query(
            `ALTER TABLE "installment_purchases" DROP COLUMN "next_charge_date", DROP COLUMN "charge_day"`,
        );
        await queryRunner.query(`ALTER TABLE "accounts" DROP COLUMN "cut_off_day_purchase_cycle"`);
        await queryRunner.query(`ALTER TABLE "accounts" DROP COLUMN "installment_reserved_cents"`);
    }
}
