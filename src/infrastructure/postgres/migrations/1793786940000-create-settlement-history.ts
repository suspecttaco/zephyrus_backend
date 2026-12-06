import type { MigrationInterface, QueryRunner } from "typeorm";

export class CreateSettlementHistory1793786940000 implements MigrationInterface {
    readonly name = "CreateSettlementHistory1793786940000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "liquidacion_historial" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "liquidacion_id" uuid NOT NULL,
                "estado_anterior" text,
                "estado_nuevo" text NOT NULL,
                "actor_id" uuid NOT NULL,
                "notas" text,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_liquidacion_historial" PRIMARY KEY ("id"),
                CONSTRAINT "fk_liquidacion_historial_liquidacion" FOREIGN KEY ("liquidacion_id") REFERENCES "liquidaciones"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_liquidacion_historial_actor" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_liquidacion_historial_estado_nuevo" CHECK ("estado_nuevo" IN ('CALCULATED_PENDING', 'NOTIFIED', 'PAID_UNDER_REVIEW', 'VERIFIED_SETTLED', 'CANCELLED')),
                CONSTRAINT "ck_liquidacion_historial_estado_anterior" CHECK ("estado_anterior" IS NULL OR "estado_anterior" IN ('CALCULATED_PENDING', 'NOTIFIED', 'PAID_UNDER_REVIEW', 'VERIFIED_SETTLED', 'CANCELLED')),
                CONSTRAINT "ck_liquidacion_historial_cambio" CHECK ("estado_anterior" IS NULL OR "estado_anterior" <> "estado_nuevo"),
                CONSTRAINT "ck_liquidacion_historial_notas" CHECK ("notas" IS NULL OR btrim("notas") <> '')
            )`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_liquidacion_historial_liquidacion" ON "liquidacion_historial" ("liquidacion_id", "seq")`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "liquidacion_historial"`);
    }
}
