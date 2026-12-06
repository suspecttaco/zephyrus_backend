import type { MigrationInterface, QueryRunner } from "typeorm";

export class CardPaymentDueDays1793787720000 implements MigrationInterface {
    readonly name = "CardPaymentDueDays1793787720000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "accounts" ADD COLUMN "payment_due_days" smallint`);
        await queryRunner.query(
            `ALTER TABLE "accounts" ADD CONSTRAINT "ck_accounts_payment_due_days" CHECK ("payment_due_days" IS NULL OR "payment_due_days" BETWEEN 1 AND 28)`,
        );
        await queryRunner.query(
            `ALTER TABLE "accounts" ADD CONSTRAINT "ck_accounts_payment_due_credit_cutoff" CHECK ("payment_due_days" IS NULL OR ("type" = 'CREDIT' AND "cut_off_day" IS NOT NULL))`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "accounts" DROP CONSTRAINT "ck_accounts_payment_due_credit_cutoff"`);
        await queryRunner.query(`ALTER TABLE "accounts" DROP CONSTRAINT "ck_accounts_payment_due_days"`);
        await queryRunner.query(`ALTER TABLE "accounts" DROP COLUMN "payment_due_days"`);
    }
}
