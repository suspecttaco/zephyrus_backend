import type { MigrationInterface, QueryRunner } from "typeorm";

export class CreateCrossBalances1793786880000 implements MigrationInterface {
    readonly name = "CreateCrossBalances1793786880000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "saldos_cruzados" (
                "grupo_id" uuid NOT NULL,
                "usuario_a_id" uuid NOT NULL,
                "usuario_b_id" uuid NOT NULL,
                "monto_centavos" bigint NOT NULL DEFAULT '0',
                "actualizado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_saldos_cruzados" PRIMARY KEY ("grupo_id", "usuario_a_id", "usuario_b_id"),
                CONSTRAINT "fk_saldos_cruzados_grupo" FOREIGN KEY ("grupo_id") REFERENCES "grupos_hogar"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_saldos_cruzados_usuario_a" FOREIGN KEY ("usuario_a_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_saldos_cruzados_usuario_b" FOREIGN KEY ("usuario_b_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_saldos_cruzados_orden" CHECK ("usuario_a_id" < "usuario_b_id")
            )`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "saldos_cruzados"`);
    }
}
