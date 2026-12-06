import type { MigrationInterface, QueryRunner } from "typeorm";

export class CreateUsers1793786400000 implements MigrationInterface {
    readonly name = "CreateUsers1793786400000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "users" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "email" text NOT NULL,
                "password_hash" text NOT NULL,
                "name" text NOT NULL,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_users" PRIMARY KEY ("id"),
                CONSTRAINT "uq_users_email" UNIQUE ("email"),
                CONSTRAINT "ck_users_email_normalized" CHECK ("email" = lower("email"))
            )`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "users"`);
    }
}
