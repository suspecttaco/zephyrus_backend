import type { MigrationInterface, QueryRunner } from "typeorm";

export class CreateExpenseCatalog1793786700000 implements MigrationInterface {
    readonly name = "CreateExpenseCatalog1793786700000";

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `CREATE TABLE "categorias_gasto" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "nombre" text NOT NULL,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "actualizado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_categorias_gasto" PRIMARY KEY ("id"),
                CONSTRAINT "ck_categorias_gasto_nombre" CHECK (btrim("nombre") <> '')
            )`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_categorias_gasto_nombre" ON "categorias_gasto" (lower("nombre"))`,
        );
        await queryRunner.query(
            `INSERT INTO "categorias_gasto" ("id", "nombre", "creado_en", "actualizado_en") VALUES
                ('c0000000-0000-4000-8000-000000000001', 'Alimentos', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
                ('c0000000-0000-4000-8000-000000000002', 'Renta', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
                ('c0000000-0000-4000-8000-000000000003', 'Servicios', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
                ('c0000000-0000-4000-8000-000000000004', 'Transporte', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
                ('c0000000-0000-4000-8000-000000000005', 'Entretenimiento', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
                ('c0000000-0000-4000-8000-000000000006', 'Salud', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
                ('c0000000-0000-4000-8000-000000000007', 'Otros', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')
            ON CONFLICT DO NOTHING`,
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "categorias_gasto"`);
    }
}
