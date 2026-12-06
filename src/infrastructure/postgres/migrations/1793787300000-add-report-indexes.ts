import type { MigrationInterface, QueryRunner } from "typeorm";

export class AddReportIndexes1793787300000 implements MigrationInterface {
    readonly name = "AddReportIndexes1793787300000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE INDEX "ix_gastos_reporte" ON "gastos" ("grupo_id", "fecha") INCLUDE ("id", "categoria_id", "pagado_por", "monto_centavos") WHERE "eliminado_en" IS NULL`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_movements_reporte" ON "movements" ("account_id", "date") INCLUDE ("category", "amount_cents") WHERE "type" = 'EXPENSE'`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "ix_movements_reporte"`);
        await queryRunner.query(`DROP INDEX "ix_gastos_reporte"`);
    }
}
