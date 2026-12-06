import type { MigrationInterface, QueryRunner } from "typeorm";

export class MovementsAccountDateIndexes1793787660000 implements MigrationInterface {
    readonly name = "MovementsAccountDateIndexes1793787660000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE INDEX "ix_movements_account_date" ON "movements" ("account_id", "date")`);
        await queryRunner.query(
            `CREATE INDEX "ix_movements_destination_date" ON "movements" ("destination_account_id", "date") WHERE "destination_account_id" IS NOT NULL`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "ix_movements_destination_date"`);
        await queryRunner.query(`DROP INDEX "ix_movements_account_date"`);
    }
}
