import type { MigrationInterface, QueryRunner } from "typeorm";

// Literal congelado: un estado nuevo en el código exige otra migración, no reescribir esta.
const STATUSES = `'CALCULATED_PENDING', 'NOTIFIED', 'PAID_UNDER_REVIEW', 'VERIFIED_SETTLED', 'CANCELLED'`;

export class CreateHouseholdProjection1793787180000 implements MigrationInterface {
    readonly name = "CreateHouseholdProjection1793787180000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "proy_gastos" (
                "gasto_id" uuid NOT NULL,
                "grupo_id" uuid NOT NULL,
                "categoria_id" uuid NOT NULL,
                "pagado_por" uuid NOT NULL,
                "monto_centavos" bigint NOT NULL,
                "fecha" TIMESTAMP WITH TIME ZONE NOT NULL,
                "eliminado" boolean NOT NULL,
                "ultima_seq" bigint NOT NULL,
                CONSTRAINT "pk_proy_gastos" PRIMARY KEY ("gasto_id"),
                CONSTRAINT "ck_proy_gastos_monto" CHECK ("monto_centavos" > 0),
                CONSTRAINT "ck_proy_gastos_seq" CHECK ("ultima_seq" > 0)
            )`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_proy_gastos_grupo_categoria" ON "proy_gastos" ("grupo_id", "categoria_id") WHERE NOT "eliminado"`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_proy_gastos_grupo_pagador" ON "proy_gastos" ("grupo_id", "pagado_por") WHERE NOT "eliminado"`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_proy_gastos_grupo_fecha" ON "proy_gastos" ("grupo_id", "fecha") WHERE NOT "eliminado"`,
        );
        await queryRunner.query(
            `CREATE TABLE "proy_liquidaciones" (
                "liquidacion_id" uuid NOT NULL,
                "grupo_id" uuid NOT NULL,
                "de_usuario_id" uuid NOT NULL,
                "a_usuario_id" uuid NOT NULL,
                "monto_centavos" bigint NOT NULL,
                "estado" text NOT NULL,
                "eliminado" boolean NOT NULL,
                "ultima_seq" bigint NOT NULL,
                CONSTRAINT "pk_proy_liquidaciones" PRIMARY KEY ("liquidacion_id"),
                CONSTRAINT "ck_proy_liquidaciones_monto" CHECK ("monto_centavos" > 0),
                CONSTRAINT "ck_proy_liquidaciones_estado" CHECK ("estado" IN (${STATUSES})),
                CONSTRAINT "ck_proy_liquidaciones_seq" CHECK ("ultima_seq" > 0)
            )`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_proy_liquidaciones_grupo_estado" ON "proy_liquidaciones" ("grupo_id", "estado") WHERE NOT "eliminado"`,
        );
        await queryRunner.query(
            `CREATE TABLE "proyecciones_checkpoint" (
                "nombre" text NOT NULL,
                "ultima_seq" bigint NOT NULL,
                "actualizado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_proyecciones_checkpoint" PRIMARY KEY ("nombre"),
                CONSTRAINT "ck_proyecciones_checkpoint_seq" CHECK ("ultima_seq" >= 0)
            )`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "proyecciones_checkpoint"`);
        await queryRunner.query(`DROP TABLE "proy_liquidaciones"`);
        await queryRunner.query(`DROP TABLE "proy_gastos"`);
    }
}
