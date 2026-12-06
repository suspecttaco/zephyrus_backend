import type { MigrationInterface, QueryRunner } from "typeorm";

const TYPES = `'SETTLEMENT_CREATED', 'SETTLEMENT_NOTIFIED', 'SETTLEMENT_PAYMENT_DECLARED', 'SETTLEMENT_PAYMENT_REJECTED', 'SETTLEMENT_VERIFIED', 'SETTLEMENT_CANCELLED'`;

export class CreateNotifications1793787000000 implements MigrationInterface {
    readonly name = "CreateNotifications1793787000000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "notificaciones" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "usuario_id" uuid NOT NULL,
                "tipo" text NOT NULL,
                "liquidacion_id" uuid NOT NULL,
                "grupo_id" uuid NOT NULL,
                "historial_id" uuid NOT NULL,
                "actor_id" uuid NOT NULL,
                "monto_centavos" bigint NOT NULL,
                "mensaje" text NOT NULL,
                "leida_en" TIMESTAMP WITH TIME ZONE,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_notificaciones" PRIMARY KEY ("id"),
                CONSTRAINT "uq_notificaciones_historial_usuario" UNIQUE ("historial_id", "usuario_id"),
                CONSTRAINT "fk_notificaciones_usuario" FOREIGN KEY ("usuario_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_notificaciones_actor" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_notificaciones_liquidacion" FOREIGN KEY ("liquidacion_id") REFERENCES "liquidaciones"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_notificaciones_grupo" FOREIGN KEY ("grupo_id") REFERENCES "grupos_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_notificaciones_historial" FOREIGN KEY ("historial_id") REFERENCES "liquidacion_historial"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_notificaciones_tipo" CHECK ("tipo" IN (${TYPES})),
                CONSTRAINT "ck_notificaciones_monto" CHECK ("monto_centavos" > 0),
                CONSTRAINT "ck_notificaciones_mensaje" CHECK (btrim("mensaje") <> ''),
                CONSTRAINT "ck_notificaciones_lectura" CHECK ("leida_en" IS NULL OR "leida_en" >= "creado_en")
            )`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_notificaciones_usuario_no_leidas" ON "notificaciones" ("usuario_id") WHERE "leida_en" IS NULL`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_notificaciones_usuario" ON "notificaciones" ("usuario_id", "creado_en" DESC, "seq" DESC)`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_liquidacion_historial_creado_en" ON "liquidacion_historial" ("creado_en")`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "ix_liquidacion_historial_creado_en"`);
        await queryRunner.query(`DROP TABLE "notificaciones"`);
    }
}
