import type { MigrationInterface, QueryRunner } from "typeorm";

export class AddUserRole1793786460000 implements MigrationInterface {
    readonly name = "AddUserRole1793786460000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "users" ADD "role" text NOT NULL DEFAULT 'USER'`);
        await queryRunner.query(
            `ALTER TABLE "users" ADD CONSTRAINT "ck_users_role" CHECK ("role" IN ('USER', 'ADMIN'))`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "users" DROP CONSTRAINT "ck_users_role"`);
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "role"`);
    }
}
