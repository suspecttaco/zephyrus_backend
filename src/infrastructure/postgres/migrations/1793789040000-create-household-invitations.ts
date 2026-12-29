import type { MigrationInterface, QueryRunner } from "typeorm";

export class CreateHouseholdInvitations1793789040000 implements MigrationInterface {
    readonly name = "CreateHouseholdInvitations1793789040000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "invitaciones_hogar" (
                "id" uuid NOT NULL,
                "grupo_id" uuid NOT NULL,
                "creada_por" uuid NOT NULL,
                "rol" text NOT NULL,
                "codigo_hash" character(64) NOT NULL,
                "creada_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "expira_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "usada_en" TIMESTAMP WITH TIME ZONE,
                "usada_por" uuid,
                "revocada_en" TIMESTAMP WITH TIME ZONE,
                CONSTRAINT "uq_invitaciones_hogar_codigo" UNIQUE ("codigo_hash"),
                CONSTRAINT "pk_invitaciones_hogar" PRIMARY KEY ("id"),
                CONSTRAINT "fk_invitaciones_hogar_grupo" FOREIGN KEY ("grupo_id")
                    REFERENCES "grupos_hogar" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_invitaciones_hogar_creador" FOREIGN KEY ("creada_por")
                    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_invitaciones_hogar_usuario" FOREIGN KEY ("usada_por")
                    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_invitaciones_hogar_rol" CHECK ("rol" IN (\x27MEMBER\x27, \x27READER\x27))
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_invitaciones_hogar_grupo" ON "invitaciones_hogar" ("grupo_id")`);
        await queryRunner.query(`CREATE INDEX "ix_invitaciones_hogar_expira" ON "invitaciones_hogar" ("expira_en")`);
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "invitaciones_hogar"`);
    }
}
