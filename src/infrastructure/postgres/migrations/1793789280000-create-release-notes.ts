import type { MigrationInterface, QueryRunner } from "typeorm";

export class CreateReleaseNotes1793789280000 implements MigrationInterface {
    readonly name = "CreateReleaseNotes1793789280000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "novedades" (
                "id" uuid NOT NULL,
                "fecha" date NOT NULL,
                "texto" character varying(4000) NOT NULL,
                "estado" character varying(10) NOT NULL,
                "avisar" boolean NOT NULL,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "primera_publicacion_at" TIMESTAMP WITH TIME ZONE,
                CONSTRAINT "pk_novedades" PRIMARY KEY ("id"),
                CONSTRAINT "uq_novedades_fecha" UNIQUE ("fecha"),
                CONSTRAINT "ck_novedades_estado" CHECK ("estado" IN ('DRAFT', 'PUBLISHED')),
                CONSTRAINT "ck_novedades_publicada"
                    CHECK ("estado" <> 'PUBLISHED' OR "primera_publicacion_at" IS NOT NULL)
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_novedades_estado_fecha" ON "novedades" ("estado", "fecha")`);
        await queryRunner.query(
            `CREATE TABLE "novedades_vistas" (
                "usuario_id" uuid NOT NULL,
                "vista_hasta" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_novedades_vistas" PRIMARY KEY ("usuario_id"),
                CONSTRAINT "fk_novedades_vistas_usuario" FOREIGN KEY ("usuario_id")
                    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION
            )`,
        );
        await queryRunner.query(
            `CREATE TRIGGER "tr_novedades_vistas_cuenta_viva" BEFORE INSERT ON "novedades_vistas"
            FOR EACH ROW EXECUTE FUNCTION "rechaza_cuenta_eliminada"('usuario_id')`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "novedades_vistas"`);
        await queryRunner.query(`DROP TABLE "novedades"`);
    }
}
