import type { MigrationInterface, QueryRunner } from "typeorm";

export class CreateHouseholdGroups1793786640000 implements MigrationInterface {
    readonly name = "CreateHouseholdGroups1793786640000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "grupos_hogar" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "nombre" text NOT NULL,
                "descripcion" text,
                "creado_por" uuid NOT NULL,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "actualizado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "eliminado_en" TIMESTAMP WITH TIME ZONE,
                CONSTRAINT "pk_grupos_hogar" PRIMARY KEY ("id"),
                CONSTRAINT "fk_grupos_hogar_creador" FOREIGN KEY ("creado_por") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_grupos_hogar_nombre" CHECK (btrim("nombre") <> ''),
                CONSTRAINT "ck_grupos_hogar_descripcion" CHECK ("descripcion" IS NULL OR btrim("descripcion") <> ''),
                CONSTRAINT "ck_grupos_hogar_eliminacion" CHECK ("eliminado_en" IS NULL OR "eliminado_en" >= "creado_en")
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_grupos_hogar_creado_por" ON "grupos_hogar" ("creado_por")`);

        await queryRunner.query(
            `CREATE TABLE "miembros_grupo" (
                "grupo_id" uuid NOT NULL,
                "usuario_id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "rol" text NOT NULL,
                "unido_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_miembros_grupo" PRIMARY KEY ("grupo_id", "usuario_id"),
                CONSTRAINT "fk_miembros_grupo_grupo" FOREIGN KEY ("grupo_id") REFERENCES "grupos_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_miembros_grupo_usuario" FOREIGN KEY ("usuario_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_miembros_grupo_rol" CHECK ("rol" IN ('GROUP_ADMIN', 'MEMBER', 'READER'))
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_miembros_grupo_usuario_id" ON "miembros_grupo" ("usuario_id")`);
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "miembros_grupo"`);
        await queryRunner.query(`DROP TABLE "grupos_hogar"`);
    }
}
