import type { MigrationInterface, QueryRunner } from "typeorm";

export class CreateExpensesAndSettlements1793786760000 implements MigrationInterface {
    readonly name = "CreateExpensesAndSettlements1793786760000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "gastos" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "grupo_id" uuid NOT NULL,
                "pagado_por" uuid NOT NULL,
                "categoria_id" uuid NOT NULL,
                "descripcion" text NOT NULL,
                "notas" text,
                "monto_centavos" bigint NOT NULL,
                "fecha" TIMESTAMP WITH TIME ZONE NOT NULL,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "actualizado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "eliminado_en" TIMESTAMP WITH TIME ZONE,
                CONSTRAINT "pk_gastos" PRIMARY KEY ("id"),
                CONSTRAINT "fk_gastos_grupo" FOREIGN KEY ("grupo_id") REFERENCES "grupos_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_gastos_pagador" FOREIGN KEY ("pagado_por") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_gastos_categoria" FOREIGN KEY ("categoria_id") REFERENCES "categorias_gasto"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_gastos_monto" CHECK ("monto_centavos" > 0),
                CONSTRAINT "ck_gastos_descripcion" CHECK (btrim("descripcion") <> ''),
                CONSTRAINT "ck_gastos_notas" CHECK ("notas" IS NULL OR btrim("notas") <> ''),
                CONSTRAINT "ck_gastos_eliminacion" CHECK ("eliminado_en" IS NULL OR "eliminado_en" >= "creado_en")
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_gastos_grupo_fecha" ON "gastos" ("grupo_id", "fecha")`);
        await queryRunner.query(`CREATE INDEX "ix_gastos_categoria_id" ON "gastos" ("categoria_id")`);
        await queryRunner.query(`CREATE INDEX "ix_gastos_pagado_por" ON "gastos" ("pagado_por")`);

        await queryRunner.query(
            `CREATE TABLE "participaciones_gasto" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "gasto_id" uuid NOT NULL,
                "usuario_id" uuid NOT NULL,
                "monto_centavos" bigint NOT NULL,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "eliminado_en" TIMESTAMP WITH TIME ZONE,
                CONSTRAINT "pk_participaciones_gasto" PRIMARY KEY ("id"),
                CONSTRAINT "fk_participaciones_gasto_gasto" FOREIGN KEY ("gasto_id") REFERENCES "gastos"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_participaciones_gasto_usuario" FOREIGN KEY ("usuario_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_participaciones_gasto_monto" CHECK ("monto_centavos" >= 0),
                CONSTRAINT "ck_participaciones_gasto_eliminacion" CHECK ("eliminado_en" IS NULL OR "eliminado_en" >= "creado_en")
            )`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_participaciones_gasto_gasto_usuario" ON "participaciones_gasto" ("gasto_id", "usuario_id") WHERE "eliminado_en" IS NULL`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_participaciones_gasto_usuario_id" ON "participaciones_gasto" ("usuario_id")`,
        );

        await queryRunner.query(
            `CREATE TABLE "liquidaciones" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "grupo_id" uuid NOT NULL,
                "de_usuario_id" uuid NOT NULL,
                "para_usuario_id" uuid NOT NULL,
                "monto_centavos" bigint NOT NULL,
                "estado" text NOT NULL DEFAULT 'CALCULATED_PENDING',
                "notas" text,
                "pagado_en" TIMESTAMP WITH TIME ZONE,
                "verificado_en" TIMESTAMP WITH TIME ZONE,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "actualizado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "eliminado_en" TIMESTAMP WITH TIME ZONE,
                CONSTRAINT "pk_liquidaciones" PRIMARY KEY ("id"),
                CONSTRAINT "fk_liquidaciones_grupo" FOREIGN KEY ("grupo_id") REFERENCES "grupos_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_liquidaciones_de_usuario" FOREIGN KEY ("de_usuario_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_liquidaciones_para_usuario" FOREIGN KEY ("para_usuario_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_liquidaciones_estado" CHECK ("estado" IN ('CALCULATED_PENDING', 'NOTIFIED', 'PAID_UNDER_REVIEW', 'VERIFIED_SETTLED', 'CANCELLED')),
                CONSTRAINT "ck_liquidaciones_monto" CHECK ("monto_centavos" > 0),
                CONSTRAINT "ck_liquidaciones_partes" CHECK ("de_usuario_id" <> "para_usuario_id"),
                CONSTRAINT "ck_liquidaciones_verificacion" CHECK ("verificado_en" IS NULL OR "pagado_en" IS NOT NULL),
                CONSTRAINT "ck_liquidaciones_notas" CHECK ("notas" IS NULL OR btrim("notas") <> ''),
                CONSTRAINT "ck_liquidaciones_eliminacion" CHECK ("eliminado_en" IS NULL OR "eliminado_en" >= "creado_en")
            )`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_liquidaciones_de_para" ON "liquidaciones" ("de_usuario_id", "para_usuario_id")`,
        );
        await queryRunner.query(`CREATE INDEX "ix_liquidaciones_grupo_id" ON "liquidaciones" ("grupo_id")`);
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "liquidaciones"`);
        await queryRunner.query(`DROP TABLE "participaciones_gasto"`);
        await queryRunner.query(`DROP TABLE "gastos"`);
    }
}
