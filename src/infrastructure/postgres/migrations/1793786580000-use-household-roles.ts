import type { MigrationInterface, QueryRunner } from "typeorm";

export class UseHouseholdRoles1793786580000 implements MigrationInterface {
    readonly name = "UseHouseholdRoles1793786580000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "users" DROP CONSTRAINT "ck_users_role"`);
        await queryRunner.query(
            `UPDATE "users" SET "role" = CASE "role" WHEN 'ADMIN' THEN 'HOUSEHOLD_ADMIN' ELSE 'MEMBER' END`,
        );
        await queryRunner.query(`ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'MEMBER'`);
        await queryRunner.query(
            `ALTER TABLE "users" ADD CONSTRAINT "ck_users_role" CHECK ("role" IN ('HOUSEHOLD_ADMIN', 'MEMBER', 'READER'))`,
        );
    }

    // READER no existe en el esquema anterior y baja a USER: el rollback pierde esa distinción.
    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "users" DROP CONSTRAINT "ck_users_role"`);
        await queryRunner.query(
            `UPDATE "users" SET "role" = CASE "role" WHEN 'HOUSEHOLD_ADMIN' THEN 'ADMIN' ELSE 'USER' END`,
        );
        await queryRunner.query(`ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'USER'`);
        await queryRunner.query(
            `ALTER TABLE "users" ADD CONSTRAINT "ck_users_role" CHECK ("role" IN ('USER', 'ADMIN'))`,
        );
    }
}
