import type { MigrationInterface, QueryRunner } from "typeorm";

export class CreateFinanceCore1793786520000 implements MigrationInterface {
    readonly name = "CreateFinanceCore1793786520000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "accounts" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "user_id" uuid NOT NULL,
                "name" text NOT NULL,
                "type" text NOT NULL,
                "balance_cents" bigint NOT NULL,
                "credit_limit_cents" bigint,
                "cut_off_day" smallint,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_accounts" PRIMARY KEY ("id"),
                CONSTRAINT "ck_accounts_type" CHECK ("type" IN ('DEBIT', 'CREDIT', 'CASH')),
                CONSTRAINT "ck_accounts_credit_limit" CHECK (("type" = 'CREDIT' AND "credit_limit_cents" IS NOT NULL AND "credit_limit_cents" > 0) OR ("type" <> 'CREDIT' AND "credit_limit_cents" IS NULL)),
                CONSTRAINT "ck_accounts_cut_off_day" CHECK ("cut_off_day" IS NULL OR "cut_off_day" BETWEEN 1 AND 31),
                CONSTRAINT "ck_accounts_balance" CHECK ("type" = 'CREDIT' OR "balance_cents" >= 0),
                CONSTRAINT "ck_accounts_credit_used" CHECK ("type" <> 'CREDIT' OR "balance_cents" <= "credit_limit_cents")
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_accounts_user_id" ON "accounts" ("user_id")`);

        await queryRunner.query(
            `CREATE TABLE "installment_purchases" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "account_id" uuid NOT NULL,
                "description" text NOT NULL,
                "total_amount_cents" bigint NOT NULL,
                "total_installments" integer NOT NULL,
                "paid_installments" integer NOT NULL,
                "advanced_installments" integer NOT NULL,
                "monthly_payment_cents" bigint NOT NULL,
                "active" boolean NOT NULL,
                "start_date" TIMESTAMP WITH TIME ZONE NOT NULL,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_installment_purchases" PRIMARY KEY ("id"),
                CONSTRAINT "ck_installment_purchases_total_installments" CHECK ("total_installments" > 0),
                CONSTRAINT "ck_installment_purchases_monthly_payment" CHECK ("monthly_payment_cents" > 0),
                CONSTRAINT "ck_installment_purchases_paid" CHECK ("paid_installments" >= 0),
                CONSTRAINT "ck_installment_purchases_advanced" CHECK ("advanced_installments" >= 0),
                CONSTRAINT "ck_installment_purchases_progress" CHECK ("paid_installments" + "advanced_installments" <= "total_installments")
            )`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_installment_purchases_account_id" ON "installment_purchases" ("account_id")`,
        );

        await queryRunner.query(
            `CREATE TABLE "movements" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "account_id" uuid NOT NULL,
                "destination_account_id" uuid,
                "type" text NOT NULL,
                "amount_cents" bigint NOT NULL,
                "category" text,
                "description" text NOT NULL,
                "date" TIMESTAMP WITH TIME ZONE NOT NULL,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "installment_purchase_id" uuid,
                CONSTRAINT "pk_movements" PRIMARY KEY ("id"),
                CONSTRAINT "ck_movements_type" CHECK ("type" IN ('INCOME', 'EXPENSE', 'TRANSFER')),
                CONSTRAINT "ck_movements_category" CHECK ("category" IS NULL OR "category" IN ('GROCERIES', 'RENT', 'TRANSPORT', 'UTILITIES', 'ENTERTAINMENT', 'OTHER')),
                CONSTRAINT "ck_movements_amount" CHECK ("amount_cents" > 0),
                CONSTRAINT "ck_movements_transfer" CHECK (("type" = 'TRANSFER') = ("destination_account_id" IS NOT NULL)),
                CONSTRAINT "ck_movements_transfer_accounts" CHECK ("destination_account_id" IS NULL OR "destination_account_id" <> "account_id"),
                CONSTRAINT "ck_movements_transfer_category" CHECK ("type" <> 'TRANSFER' OR "category" IS NULL)
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_movements_account_id" ON "movements" ("account_id")`);
        await queryRunner.query(
            `CREATE INDEX "ix_movements_destination_account_id" ON "movements" ("destination_account_id")`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_movements_installment_purchase_id" ON "movements" ("installment_purchase_id")`,
        );

        await queryRunner.query(
            `ALTER TABLE "accounts" ADD CONSTRAINT "fk_accounts_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "installment_purchases" ADD CONSTRAINT "fk_installment_purchases_account" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "movements" ADD CONSTRAINT "fk_movements_account" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "movements" ADD CONSTRAINT "fk_movements_destination_account" FOREIGN KEY ("destination_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `ALTER TABLE "movements" ADD CONSTRAINT "fk_movements_installment_purchase" FOREIGN KEY ("installment_purchase_id") REFERENCES "installment_purchases"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "movements"`);
        await queryRunner.query(`DROP TABLE "installment_purchases"`);
        await queryRunner.query(`DROP TABLE "accounts"`);
    }
}
