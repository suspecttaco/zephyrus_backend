import type { MigrationInterface, QueryRunner } from "typeorm";

export class InstallmentPartialCredit1793787840000 implements MigrationInterface {
    readonly name = "InstallmentPartialCredit1793787840000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "installment_purchases" ADD COLUMN "partial_paid_cents" bigint NOT NULL DEFAULT '0'`,
        );
        await queryRunner.query(
            `ALTER TABLE "installment_purchases" ADD CONSTRAINT "ck_installment_purchases_partial_nonneg" CHECK ("partial_paid_cents" >= 0)`,
        );
        await queryRunner.query(
            `ALTER TABLE "installment_purchases" ADD CONSTRAINT "ck_installment_purchases_partial_lt_monthly" CHECK ("partial_paid_cents" < "monthly_payment_cents")`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "installment_purchases" DROP CONSTRAINT "ck_installment_purchases_partial_lt_monthly"`,
        );
        await queryRunner.query(
            `ALTER TABLE "installment_purchases" DROP CONSTRAINT "ck_installment_purchases_partial_nonneg"`,
        );
        await queryRunner.query(`ALTER TABLE "installment_purchases" DROP COLUMN "partial_paid_cents"`);
    }
}
