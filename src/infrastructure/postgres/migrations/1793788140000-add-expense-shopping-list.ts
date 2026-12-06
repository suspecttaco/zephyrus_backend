import type { MigrationInterface, QueryRunner } from "typeorm";

export class AddExpenseShoppingList1793788140000 implements MigrationInterface {
    readonly name = "AddExpenseShoppingList1793788140000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "gastos" ADD COLUMN "lista_compras_id" uuid`);
        await queryRunner.query(
            `ALTER TABLE "gastos" ADD CONSTRAINT "fk_gastos_lista_compras" FOREIGN KEY ("lista_compras_id") REFERENCES "listas_compras" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_gastos_lista_compras" ON "gastos" ("lista_compras_id") WHERE "lista_compras_id" IS NOT NULL`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "ix_gastos_lista_compras"`);
        await queryRunner.query(`ALTER TABLE "gastos" DROP CONSTRAINT "fk_gastos_lista_compras"`);
        await queryRunner.query(`ALTER TABLE "gastos" DROP COLUMN "lista_compras_id"`);
    }
}
