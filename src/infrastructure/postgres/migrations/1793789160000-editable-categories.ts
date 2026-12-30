import type { MigrationInterface, QueryRunner } from "typeorm";

const OTHERS_ID = "c0000000-0000-4000-8000-000000000007";
const PREDEFINED = [
    { id: OTHERS_ID, name: "Otros" },
    { id: "c0000000-0000-4000-8000-000000000003", name: "Servicios" },
];

const ASSIGNABLE = [
    { table: "movements", constraint: "movements", old: "category", other: "OTHER" },
    { table: "pagos_recurrentes", constraint: "pagos_recurrentes", old: "category", other: "OTHER" },
    { table: "gastos", constraint: "gastos", old: "categoria_id", other: OTHERS_ID },
    { table: "presupuestos", constraint: "presupuestos", old: "categoria_id", other: OTHERS_ID },
];

const CATEGORY_COLUMNS = `"id", "usuario_id", "grupo_id", "base", "nombre", "archivada_en", "creado_en", "actualizado_en"`;

// Solo se restaura lo que sigue existiendo y sigue en la categoría a la que lo devolvió la reversión.
async function restoreBackup(queryRunner: QueryRunner): Promise<void> {
    const [{ found }] = (await queryRunner.query(
        `SELECT to_regclass(\x27respaldo_categorias_propias\x27) IS NOT NULL AS "found"`,
    )) as { found: boolean }[];
    if (!found) return;
    await queryRunner.query(
        `INSERT INTO "categorias_propias" (${CATEGORY_COLUMNS})
         SELECT ${CATEGORY_COLUMNS} FROM "respaldo_categorias_propias" r
         WHERE (r."usuario_id" IS NULL OR EXISTS (SELECT 1 FROM "users" u WHERE u."id" = r."usuario_id" AND u."deleted_at" IS NULL))
           AND (r."grupo_id" IS NULL OR EXISTS (SELECT 1 FROM "grupos_hogar" g WHERE g."id" = r."grupo_id"))
         ORDER BY r."seq"`,
    );
    for (const { table, old, other } of ASSIGNABLE) {
        await queryRunner.query(
            `UPDATE "${table}" t SET "categoria_propia_id" = r."categoria_id"
             FROM "respaldo_categorias_asignadas" r
             JOIN "categorias_propias" c ON c."id" = r."categoria_id"
             WHERE r."tabla" = \x27${table}\x27 AND t."id" = r."registro_id" AND t."${old}" = \x27${other}\x27`,
        );
    }
    await queryRunner.query(
        `UPDATE "proy_gastos" p SET "categoria_id" = g."categoria_propia_id" FROM "gastos" g
         WHERE g."id" = p."gasto_id" AND g."categoria_propia_id" IS NOT NULL AND p."categoria_id" = \x27${OTHERS_ID}\x27`,
    );
    await queryRunner.query(`DROP TABLE "respaldo_categorias_asignadas"`);
    await queryRunner.query(`DROP TABLE "respaldo_categorias_propias"`);
}

export class EditableCategories1793789160000 implements MigrationInterface {
    readonly name = "EditableCategories1793789160000";

    async up(queryRunner: QueryRunner): Promise<void> {
        for (const { id, name } of PREDEFINED) {
            await queryRunner.query(
                `INSERT INTO "categorias_gasto" ("id", "nombre", "creado_en", "actualizado_en")
                 SELECT $1::uuid,
                        CASE WHEN EXISTS (SELECT 1 FROM "categorias_gasto" WHERE lower("nombre") = lower($2::text))
                             THEN $2::text || \x27 (predeterminada)\x27 ELSE $2::text END,
                        \x272026-11-01T00:00:00Z\x27, \x272026-11-01T00:00:00Z\x27
                 WHERE NOT EXISTS (SELECT 1 FROM "categorias_gasto" WHERE "id" = $1::uuid)`,
                [id, name],
            );
        }
        await queryRunner.query(
            `CREATE TABLE "categorias_propias" (
                "id" uuid NOT NULL,
                "seq" BIGSERIAL NOT NULL,
                "usuario_id" uuid,
                "grupo_id" uuid,
                "base" text,
                "nombre" text,
                "archivada_en" TIMESTAMP WITH TIME ZONE,
                "creado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                "actualizado_en" TIMESTAMP WITH TIME ZONE NOT NULL,
                CONSTRAINT "pk_categorias_propias" PRIMARY KEY ("id"),
                CONSTRAINT "fk_categorias_propias_usuario" FOREIGN KEY ("usuario_id")
                    REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "fk_categorias_propias_grupo" FOREIGN KEY ("grupo_id")
                    REFERENCES "grupos_hogar" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
                CONSTRAINT "ck_categorias_propias_ambito" CHECK (num_nonnulls("usuario_id", "grupo_id") = 1),
                CONSTRAINT "ck_categorias_propias_contenido" CHECK ("base" IS NOT NULL OR "nombre" IS NOT NULL),
                CONSTRAINT "ck_categorias_propias_nombre" CHECK ("nombre" IS NULL OR btrim("nombre") <> \x27\x27)
            )`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_categorias_propias_usuario_base" ON "categorias_propias" ("usuario_id", "base") WHERE "usuario_id" IS NOT NULL AND "base" IS NOT NULL`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_categorias_propias_usuario_nombre" ON "categorias_propias" ("usuario_id", lower("nombre")) WHERE "usuario_id" IS NOT NULL`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_categorias_propias_grupo_base" ON "categorias_propias" ("grupo_id", "base") WHERE "grupo_id" IS NOT NULL AND "base" IS NOT NULL`,
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX "uq_categorias_propias_grupo_nombre" ON "categorias_propias" ("grupo_id", lower("nombre")) WHERE "grupo_id" IS NOT NULL`,
        );
        for (const { table, constraint } of ASSIGNABLE) {
            await queryRunner.query(`ALTER TABLE "${table}" ADD COLUMN "categoria_propia_id" uuid`);
            await queryRunner.query(
                `ALTER TABLE "${table}" ADD CONSTRAINT "fk_${constraint}_categoria_propia" FOREIGN KEY ("categoria_propia_id")
                    REFERENCES "categorias_propias" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
            );
        }
        await queryRunner.query(
            `CREATE INDEX "ix_movements_categoria_propia" ON "movements" ("categoria_propia_id") WHERE "categoria_propia_id" IS NOT NULL`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_pagos_recurrentes_categoria_propia" ON "pagos_recurrentes" ("categoria_propia_id") WHERE "categoria_propia_id" IS NOT NULL`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_gastos_categoria_propia" ON "gastos" ("categoria_propia_id") WHERE "categoria_propia_id" IS NOT NULL`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_presupuestos_categoria_propia" ON "presupuestos" ("categoria_propia_id") WHERE "categoria_propia_id" IS NOT NULL`,
        );
        for (const table of ["movements", "pagos_recurrentes"]) {
            await queryRunner.query(
                `ALTER TABLE "${table}" ADD CONSTRAINT "ck_${table}_categoria_propia" CHECK ("categoria_propia_id" IS NULL OR ("category" IS NOT NULL AND "category" = \x27OTHER\x27))`,
            );
        }
        await queryRunner.query(`DROP INDEX "ix_gastos_reporte"`);
        await queryRunner.query(`DROP INDEX "ix_movements_reporte"`);
        await queryRunner.query(
            `CREATE INDEX "ix_gastos_reporte" ON "gastos" ("grupo_id", "fecha") INCLUDE ("id", "categoria_id", "categoria_propia_id", "pagado_por", "monto_centavos") WHERE "eliminado_en" IS NULL`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_movements_reporte" ON "movements" ("account_id", "date") INCLUDE ("category", "categoria_propia_id", "amount_cents") WHERE "type" = 'EXPENSE'`,
        );
        await restoreBackup(queryRunner);
    }

    // La versión anterior no conoce las categorías propias: los registros vuelven a «Otro»/«Otros», que ya guardan en la
    // columna antigua, y lo que se perdería queda respaldado para el siguiente up.
    async down(queryRunner: QueryRunner): Promise<void> {
        const [{ found }] = (await queryRunner.query(
            `SELECT EXISTS (SELECT 1 FROM "categorias_propias") AS "found"`,
        )) as { found: boolean }[];
        if (found) {
            await queryRunner.query(`CREATE TABLE "respaldo_categorias_propias" AS SELECT * FROM "categorias_propias"`);
            await queryRunner.query(
                `CREATE TABLE "respaldo_categorias_asignadas" ("tabla" text NOT NULL, "registro_id" uuid NOT NULL, "categoria_id" uuid NOT NULL)`,
            );
            for (const { table } of ASSIGNABLE) {
                await queryRunner.query(
                    `INSERT INTO "respaldo_categorias_asignadas"
                     SELECT \x27${table}\x27, "id", "categoria_propia_id" FROM "${table}" WHERE "categoria_propia_id" IS NOT NULL`,
                );
            }
            await queryRunner.query(
                `UPDATE "proy_gastos" SET "categoria_id" = \x27${OTHERS_ID}\x27 WHERE "categoria_id" IN
                    (SELECT "id" FROM "categorias_propias" WHERE "grupo_id" IS NOT NULL AND "base" IS NULL)`,
            );
        }
        await queryRunner.query(`DROP INDEX "ix_gastos_reporte"`);
        await queryRunner.query(`DROP INDEX "ix_movements_reporte"`);
        await queryRunner.query(
            `CREATE INDEX "ix_gastos_reporte" ON "gastos" ("grupo_id", "fecha") INCLUDE ("id", "categoria_id", "pagado_por", "monto_centavos") WHERE "eliminado_en" IS NULL`,
        );
        await queryRunner.query(
            `CREATE INDEX "ix_movements_reporte" ON "movements" ("account_id", "date") INCLUDE ("category", "amount_cents") WHERE "type" = 'EXPENSE'`,
        );
        // Borrar la columna arrastra su clave foránea, su índice y el CHECK.
        for (const { table } of ASSIGNABLE) {
            await queryRunner.query(`ALTER TABLE "${table}" DROP COLUMN "categoria_propia_id"`);
        }
        await queryRunner.query(`DROP TABLE "categorias_propias"`);
    }
}
