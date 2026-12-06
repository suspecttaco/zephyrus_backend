import type { MigrationInterface, QueryRunner } from "typeorm";

export class AddExpenseFolio1793787360000 implements MigrationInterface {
    readonly name = "AddExpenseFolio1793787360000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "gastos" ADD COLUMN "folio" integer`);
        await queryRunner.query(
            `UPDATE "gastos" g SET "folio" = s."n" FROM (SELECT "id", ROW_NUMBER() OVER (PARTITION BY "grupo_id" ORDER BY "creado_en", "seq") AS "n" FROM "gastos") s WHERE g."id" = s."id"`,
        );
        await queryRunner.query(`ALTER TABLE "gastos" ALTER COLUMN "folio" SET NOT NULL`);
        await queryRunner.query(`ALTER TABLE "gastos" ADD CONSTRAINT "ck_gastos_folio" CHECK ("folio" >= 1)`);
        await queryRunner.query(`CREATE UNIQUE INDEX "ux_gastos_grupo_folio" ON "gastos" ("grupo_id", "folio")`);
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "ux_gastos_grupo_folio"`);
        await queryRunner.query(`ALTER TABLE "gastos" DROP CONSTRAINT "ck_gastos_folio"`);
        await queryRunner.query(`ALTER TABLE "gastos" DROP COLUMN "folio"`);
    }
}
