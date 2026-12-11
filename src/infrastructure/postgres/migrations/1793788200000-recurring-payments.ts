import type { MigrationInterface, QueryRunner } from "typeorm";

// Literales congelados: una migración no debe cambiar si los catálogos del código crecen (un tipo nuevo exige otra migración).
const PREVIOUS_BASE_TYPES = `'expense.created', 'expense.updated', 'expense.deleted', 'participation.created', 'participation.updated', 'participation.deleted', 'settlement.created', 'settlement.updated', 'settlement.deleted', 'settlement.status_changed', 'settlement.settled', 'account.created', 'account.updated', 'account.deleted', 'movement.created', 'movement.updated', 'movement.deleted', 'installment_purchase.created', 'installment_purchase.paid', 'installment_purchase.advanced', 'installment_purchase.cancelled', 'user.role_changed', 'loan.registered', 'loan.payment_registered', 'loan.liquidated', 'investment.created', 'investment.contribution_registered', 'investment.return_registered', 'shopping_list.created', 'shopping_list.item_added', 'shopping_list.item_purchased', 'installment_purchase.charged'`;
const CONTACT_TYPES = `'contact.created', 'contact.updated', 'contact.archived', 'contact.restored', 'contact.deleted'`;
const PERSONAL_DEBT_TYPES = `'personal_debt.created', 'personal_debt.collected', 'personal_debt.settled', 'personal_debt.cancelled', 'personal_debt.installments_synced'`;
const HOUSEHOLD_DEBT_TYPES = `'household_debt.created', 'household_debt.collected', 'household_debt.settled', 'household_debt.cancelled', 'household_debt.disputed', 'household_debt.dispute_withdrawn', 'household_debt.dispute_resolved'`;
const PREVIOUS_DOMAIN_TYPES = `${PREVIOUS_BASE_TYPES}, ${CONTACT_TYPES}, ${PERSONAL_DEBT_TYPES}, ${HOUSEHOLD_DEBT_TYPES}`;
const RECURRING_PAYMENT_TYPES = `'recurring_payment.created', 'recurring_payment.updated', 'recurring_payment.deleted'`;
const PREVIOUS_AGGREGATES = `'expense', 'participation', 'settlement', 'account', 'movement', 'installment_purchase', 'user', 'loan', 'investment', 'shopping_list', 'contact', 'personal_debt', 'household_debt'`;
const SECURITY_ACTIONS = `'auth.login_succeeded', 'auth.login_failed', 'auth.login_throttled', 'auth.register_succeeded', 'auth.register_failed', 'access.denied', 'security.audit_suppressed'`;
const SECURITY_ENTITIES = `'auth', 'access', 'security'`;

async function replaceEventChecks(queryRunner: QueryRunner, types: string, aggregates: string): Promise<void> {
    await queryRunner.query(
        `ALTER TABLE "eventos_dominio" DROP CONSTRAINT "ck_eventos_dominio_tipo", DROP CONSTRAINT "ck_eventos_dominio_agregado"`,
    );
    await queryRunner.query(
        `ALTER TABLE "eventos_dominio"
            ADD CONSTRAINT "ck_eventos_dominio_tipo" CHECK ("tipo" IN (${types})),
            ADD CONSTRAINT "ck_eventos_dominio_agregado" CHECK ("agregado" IN (${aggregates}) AND split_part("tipo", '.', 1) = "agregado")`,
    );
}

async function replaceAuditChecks(queryRunner: QueryRunner, actions: string, entities: string): Promise<void> {
    await queryRunner.query(
        `ALTER TABLE "audit_logs" DROP CONSTRAINT "ck_audit_logs_accion", DROP CONSTRAINT "ck_audit_logs_entidad"`,
    );
    await queryRunner.query(
        `ALTER TABLE "audit_logs"
            ADD CONSTRAINT "ck_audit_logs_accion" CHECK ("accion" IN (${actions}, ${SECURITY_ACTIONS})),
            ADD CONSTRAINT "ck_audit_logs_entidad" CHECK ("entidad" IN (${entities}, ${SECURITY_ENTITIES}) AND split_part("accion", '.', 1) = "entidad")`,
    );
}

export class RecurringPayments1793788200000 implements MigrationInterface {
    readonly name = "RecurringPayments1793788200000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "pagos_recurrentes" (
                "id" uuid NOT NULL,
                "user_id" uuid NOT NULL,
                "account_id" uuid NOT NULL,
                "name" text NOT NULL,
                "amount_cents" bigint NOT NULL,
                "frequency" text NOT NULL,
                "pay_day" integer NOT NULL,
                "pay_month" integer,
                "start_date" date NOT NULL,
                "category" text,
                "processing_days" integer NOT NULL DEFAULT 0,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_pagos_recurrentes" PRIMARY KEY ("id"),
                CONSTRAINT "fk_pagos_recurrentes_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_pagos_recurrentes_account" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_pagos_recurrentes_name" CHECK (char_length(btrim("name")) BETWEEN 1 AND 200),
                CONSTRAINT "ck_pagos_recurrentes_amount" CHECK ("amount_cents" > 0),
                CONSTRAINT "ck_pagos_recurrentes_frequency" CHECK ("frequency" IN ('WEEKLY', 'MONTHLY', 'YEARLY')),
                CONSTRAINT "ck_pagos_recurrentes_pay_day" CHECK ("pay_day" BETWEEN 1 AND 31),
                CONSTRAINT "ck_pagos_recurrentes_weekly_day" CHECK ("frequency" <> 'WEEKLY' OR "pay_day" <= 7),
                CONSTRAINT "ck_pagos_recurrentes_pay_month" CHECK (("frequency" = 'YEARLY') = ("pay_month" IS NOT NULL) AND ("pay_month" IS NULL OR "pay_month" BETWEEN 1 AND 12)),
                CONSTRAINT "ck_pagos_recurrentes_processing" CHECK ("processing_days" BETWEEN 0 AND 10),
                CONSTRAINT "ck_pagos_recurrentes_category" CHECK ("category" IS NULL OR "category" IN ('GROCERIES', 'RENT', 'TRANSPORT', 'UTILITIES', 'ENTERTAINMENT', 'OTHER')),
                CONSTRAINT "ck_pagos_recurrentes_updated" CHECK ("updated_at" >= "created_at")
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_pagos_recurrentes_user_id" ON "pagos_recurrentes" ("user_id")`);
        await queryRunner.query(`CREATE INDEX "ix_pagos_recurrentes_account_id" ON "pagos_recurrentes" ("account_id")`);

        await queryRunner.query(`ALTER TABLE "movements" ADD COLUMN "posted_date" date`);
        await queryRunner.query(`ALTER TABLE "movements" ADD COLUMN "recurring_payment_id" uuid`);
        await queryRunner.query(`ALTER TABLE "movements" ADD COLUMN "occurrence_date" date`);
        await queryRunner.query(
            `ALTER TABLE "movements" ADD CONSTRAINT "fk_movements_recurring_payment" FOREIGN KEY ("recurring_payment_id") REFERENCES "pagos_recurrentes"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "movements" ADD CONSTRAINT "ck_movements_recurring_link" CHECK (("recurring_payment_id" IS NULL) = ("occurrence_date" IS NULL))`,
        );
        await queryRunner.query(
            `ALTER TABLE "movements" ADD CONSTRAINT "ck_movements_posted_date" CHECK ("posted_date" IS NULL OR "type" <> 'TRANSFER')`,
        );
        await queryRunner.query(
            `ALTER TABLE "movements" ADD CONSTRAINT "ck_movements_recurring_expense" CHECK ("recurring_payment_id" IS NULL OR "type" = 'EXPENSE')`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_movements_recurring_occurrence" ON "movements" ("recurring_payment_id", "occurrence_date") WHERE "recurring_payment_id" IS NOT NULL`,
        );

        await replaceEventChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${RECURRING_PAYMENT_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'recurring_payment'`,
        );
        await replaceAuditChecks(
            queryRunner,
            `${PREVIOUS_DOMAIN_TYPES}, ${RECURRING_PAYMENT_TYPES}`,
            `${PREVIOUS_AGGREGATES}, 'recurring_payment'`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        // Los eventos se borran antes de restaurar los CHECK (no los admitirían); es una reversión de esquema de
        // desarrollo y los triggers de inmutabilidad se rehabilitan en cuanto termina el borrado.
        await queryRunner.query(`ALTER TABLE "eventos_dominio" DISABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`DELETE FROM "eventos_dominio" WHERE "agregado" = 'recurring_payment'`);
        await queryRunner.query(`ALTER TABLE "eventos_dominio" ENABLE TRIGGER "tr_eventos_dominio_inmutable"`);
        await queryRunner.query(`ALTER TABLE "audit_logs" DISABLE TRIGGER "tr_audit_logs_inmutable"`);
        await queryRunner.query(`DELETE FROM "audit_logs" WHERE "entidad" = 'recurring_payment'`);
        await queryRunner.query(`ALTER TABLE "audit_logs" ENABLE TRIGGER "tr_audit_logs_inmutable"`);

        await replaceAuditChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);
        await replaceEventChecks(queryRunner, PREVIOUS_DOMAIN_TYPES, PREVIOUS_AGGREGATES);

        await queryRunner.query(`DROP INDEX "uq_movements_recurring_occurrence"`);
        await queryRunner.query(`ALTER TABLE "movements" DROP CONSTRAINT "ck_movements_recurring_expense"`);
        await queryRunner.query(`ALTER TABLE "movements" DROP CONSTRAINT "ck_movements_posted_date"`);
        await queryRunner.query(`ALTER TABLE "movements" DROP CONSTRAINT "ck_movements_recurring_link"`);
        await queryRunner.query(`ALTER TABLE "movements" DROP CONSTRAINT "fk_movements_recurring_payment"`);
        await queryRunner.query(`ALTER TABLE "movements" DROP COLUMN "occurrence_date"`);
        await queryRunner.query(`ALTER TABLE "movements" DROP COLUMN "recurring_payment_id"`);
        await queryRunner.query(`ALTER TABLE "movements" DROP COLUMN "posted_date"`);
        await queryRunner.query(`DROP TABLE "pagos_recurrentes"`);
    }
}
