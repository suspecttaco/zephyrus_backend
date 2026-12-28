import type { MigrationInterface, QueryRunner } from "typeorm";

export class CreateUserFeedback1793788920000 implements MigrationInterface {
    readonly name = "CreateUserFeedback1793788920000";

    async up(queryRunner: QueryRunner): Promise<void> {
        // Sin CHECK de longitud mínima: PostgreSQL cuenta puntos de código y la entrada, unidades UTF-16.
        await queryRunner.query(
            `CREATE TABLE "comentarios_usuario" (
                "id" uuid NOT NULL,
                "usuario_id" uuid NOT NULL,
                "tipo" character varying(10) NOT NULL,
                "mensaje" character varying(2000) NOT NULL,
                "pantalla" character varying(200),
                "version_app" character varying(20),
                "navegador" character varying(300),
                "pantalla_ancho" integer,
                "pantalla_alto" integer,
                "estado" character varying(10) NOT NULL,
                "created_at" TIMESTAMP WITH TIME ZONE NOT NULL,
                "estado_cambiado_at" TIMESTAMP WITH TIME ZONE,
                CONSTRAINT "pk_comentarios_usuario" PRIMARY KEY ("id"),
                CONSTRAINT "fk_comentarios_usuario_usuario" FOREIGN KEY ("usuario_id")
                    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_comentarios_usuario_tipo" CHECK ("tipo" IN ('BUG', 'IDEA', 'OTHER')),
                CONSTRAINT "ck_comentarios_usuario_estado" CHECK ("estado" IN ('NEW', 'READ', 'RESOLVED'))
            )`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_comentarios_usuario_estado" ON "comentarios_usuario" ("estado", "created_at", "id")`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_comentarios_usuario_usuario" ON "comentarios_usuario" ("usuario_id")`,
        );
        await queryRunner.query(
            `CREATE TRIGGER "tr_comentarios_usuario_cuenta_viva" BEFORE INSERT ON "comentarios_usuario"
            FOR EACH ROW EXECUTE FUNCTION "rechaza_cuenta_eliminada"('usuario_id')`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "comentarios_usuario"`);
    }
}
