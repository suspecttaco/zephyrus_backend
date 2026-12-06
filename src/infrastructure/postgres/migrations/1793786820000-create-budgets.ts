import type { MigrationInterface, QueryRunner } from "typeorm";

export class CreateBudgets1793786820000 implements MigrationInterface {
    readonly name = "CreateBudgets1793786820000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "presupuestos" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "grupo_id" uuid NOT NULL,
                "categoria_id" uuid NOT NULL,
                "creado_por" uuid NOT NULL,
                "monto_limite_centavos" bigint NOT NULL,
                "periodo_inicio" TIMESTAMP WITH TIME ZONE NOT NULL,
                "periodo_fin" TIMESTAMP WITH TIME ZONE NOT NULL,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_presupuestos" PRIMARY KEY ("id"),
                CONSTRAINT "fk_presupuestos_grupo" FOREIGN KEY ("grupo_id") REFERENCES "grupos_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_presupuestos_categoria" FOREIGN KEY ("categoria_id") REFERENCES "categorias_gasto"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_presupuestos_creador" FOREIGN KEY ("creado_por") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_presupuestos_monto" CHECK ("monto_limite_centavos" > 0),
                CONSTRAINT "ck_presupuestos_periodo" CHECK ("periodo_fin" > "periodo_inicio")
            )`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_presupuestos_grupo_periodo" ON "presupuestos" ("grupo_id", "periodo_inicio")`,
        );
        await queryRunner.query(`CREATE INDEX "ix_presupuestos_categoria_id" ON "presupuestos" ("categoria_id")`);
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "presupuestos"`);
    }
}
