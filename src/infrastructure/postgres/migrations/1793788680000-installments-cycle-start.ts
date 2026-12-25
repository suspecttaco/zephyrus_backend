import type { MigrationInterface, QueryRunner } from "typeorm";

// `target` es el corte buscado dentro del mes `month`, ajustado a su largo.
const cutOffIn = (month: string): string =>
    `((${month}) + (LEAST("c", EXTRACT(DAY FROM ((${month}) + interval '1 month - 1 day'))::int) - 1))`;

const PENDING = `SELECT "p"."id", "a"."cut_off_day" AS "c", "p"."next_charge_date" AS "d",
        date_trunc('month', "p"."next_charge_date")::date AS "m",
        CASE WHEN "a"."cut_off_day_purchase_cycle" = 'CLOSING' THEN 1 ELSE 0 END AS "shift"
    FROM "installment_purchases" AS "p" JOIN "accounts" AS "a" ON "a"."id" = "p"."account_id"
    WHERE "p"."active" AND "p"."next_charge_date" IS NOT NULL AND "a"."cut_off_day" IS NOT NULL`;

const PREVIOUS_MONTH = `("m" - interval '1 month')::date`;
const FOLLOWING_MONTH = `("m" + interval '1 month')::date`;

export class InstallmentsCycleStart1793788680000 implements MigrationInterface {
    readonly name = "InstallmentsCycleStart1793788680000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "movements" ADD COLUMN "billed_at_cut_off" boolean NOT NULL DEFAULT false`,
        );
        await queryRunner.query(
            `UPDATE "movements" SET "billed_at_cut_off" = true WHERE "installment_purchase_id" IS NOT NULL`,
        );
        // La fecha vieja cerraba el ciclo que ahora abre en el corte anterior; las vencidas las carga el primer barrido.
        await queryRunner.query(
            `UPDATE "installment_purchases" AS "target" SET "next_charge_date" =
                 (CASE WHEN ${cutOffIn(`"m"`)} < "d" THEN ${cutOffIn(`"m"`)} ELSE ${cutOffIn(PREVIOUS_MONTH)} END) + "shift"
             FROM (${PENDING}) AS "pending" WHERE "target"."id" = "pending"."id"`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `UPDATE "installment_purchases" AS "target" SET "next_charge_date" =
                 CASE WHEN ${cutOffIn(`"m"`)} >= "d" - "shift" THEN ${cutOffIn(`"m"`)} ELSE ${cutOffIn(FOLLOWING_MONTH)} END
             FROM (
                 SELECT "id", "c", "d", "shift", date_trunc('month', "d" - "shift")::date AS "m" FROM (${PENDING}) AS "p"
             ) AS "pending" WHERE "target"."id" = "pending"."id"`,
        );
        await queryRunner.query(`ALTER TABLE "movements" DROP COLUMN "billed_at_cut_off"`);
    }
}
