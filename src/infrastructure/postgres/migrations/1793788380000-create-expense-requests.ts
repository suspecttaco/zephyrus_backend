import type { MigrationInterface, QueryRunner } from "typeorm";

export class CreateExpenseRequests1793788380000 implements MigrationInterface {
    readonly name = "CreateExpenseRequests1793788380000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "solicitudes_gasto" (
                "usuario_id" uuid NOT NULL,
                "clave" text NOT NULL,
                "huella" text NOT NULL,
                "gasto_id" uuid NOT NULL,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_solicitudes_gasto" PRIMARY KEY ("usuario_id", "clave"),
                CONSTRAINT "fk_solicitudes_gasto_usuario" FOREIGN KEY ("usuario_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_solicitudes_gasto_gasto" FOREIGN KEY ("gasto_id") REFERENCES "gastos"("id") ON DELETE RESTRICT ON UPDATE NO ACTION
            )`,
        );
        await queryRunner.query(`CREATE INDEX "ix_solicitudes_gasto_gasto_id" ON "solicitudes_gasto" ("gasto_id")`);
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "solicitudes_gasto"`);
    }
}
