import type { MigrationInterface, QueryRunner } from "typeorm";

// La bitácora y los eventos anteriores conservan el valor antiguo: son registros de solo anexado.
async function renameRole(queryRunner: QueryRunner, from: string, to: string): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP CONSTRAINT "ck_users_role"`);
    await queryRunner.query(`UPDATE "users" SET "role" = '${to}' WHERE "role" = '${from}'`);
    await queryRunner.query(
        `ALTER TABLE "users" ADD CONSTRAINT "ck_users_role" CHECK ("role" IN ('${to}', 'MEMBER', 'READER'))`,
    );
}

export class SystemAdminRole1793788860000 implements MigrationInterface {
    readonly name = "SystemAdminRole1793788860000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await renameRole(queryRunner, "HOUSEHOLD_ADMIN", "SYSTEM_ADMIN");
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await renameRole(queryRunner, "SYSTEM_ADMIN", "HOUSEHOLD_ADMIN");
    }
}
