import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { CategoryResolver } from "../../src/application/category-resolver.js";
import {
    HouseholdCategoryAccess,
    PersonalCategoryAccess,
} from "../../src/application/use-cases/categories/category-access.js";
import { CreateScopedCategory } from "../../src/application/use-cases/categories/create-scoped-category.js";
import { ListScopedCategories } from "../../src/application/use-cases/categories/list-scoped-categories.js";
import { MAX_ACTIVE_CATEGORIES, PERSONAL_BASE_CATEGORIES } from "../../src/domain/category-list.js";
import { UserRole } from "../../src/domain/enums.js";
import { ResourceLimitError } from "../../src/domain/errors.js";
import { demoContext } from "../support/demo-context.js";
import { OTHERS_CATEGORY_ID, UTILITIES_CATEGORY_ID } from "../../src/domain/expense-category-catalog.js";
import { migrations } from "../../src/infrastructure/postgres/migrations/index.js";
import { migrateToLatest, revertLastMigration } from "../../src/infrastructure/postgres/migrator.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import { defineOwnCategoryRepositoryContract } from "../contracts/own-category-repository-contract.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import {
    connectTestDataSource,
    createPostgresBackend,
    openTestDataSource,
    resetTables,
} from "./postgres-test-support.js";

const NAME = "EditableCategories1793789160000";
const AT = "2026-11-05T12:00:00Z";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineOwnCategoryRepositoryContract("postgres", () => createPostgresBackend(dataSource));

void test("N101 R7: en PostgreSQL las altas simultáneas no superan el tope en ningún ámbito", async () => {
    await resetTables(dataSource);
    const repos = createPostgresRepositories(dataSource);
    await seedFixtures(repos);
    const resolver = new CategoryResolver(repos.ownCategoryRepository, repos.expenseCategoryRepository);
    const context = { ...demoContext(), role: UserRole.MEMBER };
    for (const [access, targetId, bases] of [
        [
            new HouseholdCategoryAccess(repos.groupRepository, repos.groupMembershipRepository, repos.budgetRepository),
            DEMO_GROUP_ID,
            (await repos.expenseCategoryRepository.listAll()).length,
        ],
        [
            new PersonalCategoryAccess(
                repos.userRepository,
                repos.recurringPaymentRepository,
                repos.accountRepository,
                repos.installmentPurchaseRepository,
            ),
            context.ownerUserId,
            PERSONAL_BASE_CATEGORIES.length,
        ],
    ] as const) {
        const create = new CreateScopedCategory(access, resolver, repos.ownCategoryRepository, repos.unitOfWork);
        const free = MAX_ACTIVE_CATEGORIES - bases;
        const results = await Promise.allSettled(
            Array.from({ length: free + 4 }, (_, index) =>
                create.execute({ context, targetId, name: `Paralela ${String(index)}` }),
            ),
        );
        assert.equal(results.filter((result) => result.status === "fulfilled").length, free);
        for (const result of results) {
            if (result.status === "rejected") assert.ok(result.reason instanceof ResourceLimitError);
        }
        const list = await new ListScopedCategories(access, resolver).execute({ context, targetId });
        assert.equal(list.used, MAX_ACTIVE_CATEGORIES);
    }
});

const snapshot = async (source: DataSource): Promise<unknown> => ({
    columns: await source.query<unknown[]>(
        `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name NOT LIKE 'respaldo\\_%' ORDER BY 1, 2`,
    ),
    indexes: await source.query<unknown[]>(
        `SELECT indexname, indexdef FROM pg_indexes
         WHERE schemaname = 'public' AND tablename NOT LIKE 'respaldo\\_%' ORDER BY 1`,
    ),
    constraints: await source.query<unknown[]>(
        `SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
         WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2`,
    ),
});

const column = async (source: DataSource, sql: string): Promise<unknown[]> =>
    (await source.query<Record<string, unknown>[]>(sql)).map((row) => Object.values(row));

const records = async (source: DataSource) => ({
    expenses: await column(source, `SELECT id, categoria_id, monto_centavos FROM gastos ORDER BY id`),
    budgets: await column(source, `SELECT id, categoria_id, monto_limite_centavos FROM presupuestos ORDER BY id`),
    movements: await column(source, `SELECT id, category, amount_cents FROM movements ORDER BY id`),
    projected: await column(source, `SELECT gasto_id, categoria_id, monto_centavos FROM proy_gastos ORDER BY gasto_id`),
    totals: await column(
        source,
        `SELECT categoria_id, sum(monto_centavos) FROM gastos WHERE eliminado_en IS NULL GROUP BY 1 ORDER BY 1`,
    ),
});

async function seedPrevious(source: DataSource) {
    await seedFixtures(createPostgresRepositories(source));
    const ids = { expense: randomUUID(), utility: randomUUID(), budget: randomUUID(), account: randomUUID() };
    const movement = randomUUID();
    for (const [folio, id, categoryId, cents] of [
        [1, ids.expense, OTHERS_CATEGORY_ID, 700],
        [2, ids.utility, UTILITIES_CATEGORY_ID, 300],
    ] as const) {
        await source.query<unknown[]>(
            `INSERT INTO gastos (id, grupo_id, folio, pagado_por, categoria_id, descripcion, monto_centavos, fecha, creado_en, actualizado_en)
             VALUES ($1, $2, $3, $4, $5, 'Compra', $6, $7, $7, $7)`,
            [id, DEMO_GROUP_ID, folio, DEMO_USER_ID, categoryId, cents, AT],
        );
        await source.query<unknown[]>(
            `INSERT INTO proy_gastos (gasto_id, grupo_id, categoria_id, pagado_por, monto_centavos, fecha, eliminado, ultima_seq)
             VALUES ($1, $2, $3, $4, $5, $6, false, 1)`,
            [id, DEMO_GROUP_ID, categoryId, DEMO_USER_ID, cents, AT],
        );
    }
    await source.query<unknown[]>(
        `INSERT INTO presupuestos (id, grupo_id, categoria_id, creado_por, monto_limite_centavos, periodo_inicio, periodo_fin, creado_en)
         VALUES ($1, $2, $3, $4, 5000, '2026-11-01', '2026-12-01', $5)`,
        [ids.budget, DEMO_GROUP_ID, OTHERS_CATEGORY_ID, DEMO_USER_ID, AT],
    );
    await source.query<unknown[]>(
        `INSERT INTO accounts (id, user_id, name, type, balance_cents, created_at) VALUES ($1, $2, 'Efectivo', 'CASH', 0, $3)`,
        [ids.account, DEMO_USER_ID, AT],
    );
    await source.query<unknown[]>(
        `INSERT INTO movements (id, account_id, type, amount_cents, category, description, date, created_at, es_prestamo_efectivo, billed_at_cut_off)
         VALUES ($1, $2, 'EXPENSE', 900, 'OTHER', 'Compra', $3, $3, false, false)`,
        [movement, ids.account, AT],
    );
    return { ...ids, movement };
}

const insertCategory = async (source: DataSource, scope: "usuario_id" | "grupo_id", owner: string, name: string) => {
    const id = randomUUID();
    await source.query<unknown[]>(
        `INSERT INTO categorias_propias (id, ${scope}, nombre, creado_en, actualizado_en) VALUES ($1, $2, $3, $4, $4)`,
        [id, owner, name, AT],
    );
    return id;
};

void test("N101 R21, R22: subir con datos previos no los toca y bajar y volver a subir conserva registros y cifras", async () => {
    const index = migrations.findIndex((migration) => new migration().name === NAME);
    const previous = await connectTestDataSource({ dropSchema: true, migrations: migrations.slice(0, index) });
    await migrateToLatest(previous);
    const schema = await snapshot(previous);
    const ids = await seedPrevious(previous);
    const before = await records(previous);
    await previous.destroy();

    const current = await connectTestDataSource({ migrations: migrations.slice(0, index + 1) });
    try {
        assert.deepEqual(await migrateToLatest(current), [NAME]);
        assert.deepEqual(await records(current), before);
        assert.deepEqual(
            await column(current, `SELECT count(*)::int FROM gastos WHERE categoria_propia_id IS NOT NULL`),
            [[0]],
        );
        assert.equal(await revertLastMigration(current), NAME);
        assert.deepEqual(await snapshot(current), schema);
        assert.deepEqual(await records(current), before);
        assert.deepEqual(await column(current, `SELECT to_regclass('respaldo_categorias_propias')`), [[null]]);
        assert.deepEqual(await migrateToLatest(current), [NAME]);

        const household = await insertCategory(current, "grupo_id", DEMO_GROUP_ID, "Mascotas");
        const personal = await insertCategory(current, "usuario_id", DEMO_USER_ID, "Gimnasio");
        const gone = await insertCategory(current, "usuario_id", OTHER_USER_ID, "Viajes");
        await current.query(`UPDATE gastos SET categoria_propia_id = $1 WHERE id = $2`, [household, ids.expense]);
        await current.query(`UPDATE proy_gastos SET categoria_id = $1 WHERE gasto_id = $2`, [household, ids.expense]);
        await current.query(`UPDATE presupuestos SET categoria_propia_id = $1 WHERE id = $2`, [household, ids.budget]);
        await current.query(`UPDATE movements SET categoria_propia_id = $1 WHERE id = $2`, [personal, ids.movement]);
        const assigned = () =>
            column(
                current,
                `SELECT categoria_propia_id FROM gastos WHERE categoria_propia_id IS NOT NULL
                 UNION ALL SELECT categoria_propia_id FROM presupuestos WHERE categoria_propia_id IS NOT NULL
                 UNION ALL SELECT categoria_propia_id FROM movements WHERE categoria_propia_id IS NOT NULL`,
            );

        assert.equal(await revertLastMigration(current), NAME);
        assert.deepEqual(await snapshot(current), schema);
        const reverted = await records(current);
        assert.deepEqual(reverted, before);
        assert.deepEqual(await column(current, `SELECT count(*)::int FROM respaldo_categorias_asignadas`), [[3]]);
        await current.query(`UPDATE users SET deleted_at = now() WHERE id = $1`, [OTHER_USER_ID]);

        assert.deepEqual(await migrateToLatest(current), [NAME]);
        assert.deepEqual(await assigned(), [[household], [household], [personal]]);
        assert.deepEqual(await column(current, `SELECT nombre FROM categorias_propias ORDER BY nombre`), [
            ["Gimnasio"],
            ["Mascotas"],
        ]);
        assert.deepEqual(await column(current, `SELECT id FROM categorias_propias WHERE id = '${gone}'`), []);
        assert.deepEqual(
            await column(current, `SELECT categoria_id FROM proy_gastos WHERE gasto_id = '${ids.expense}'`),
            [[household]],
        );
        assert.deepEqual(
            await column(
                current,
                `SELECT to_regclass('respaldo_categorias_propias') AS a, to_regclass('respaldo_categorias_asignadas') AS b`,
            ),
            [[null, null]],
        );
        await assert.rejects(
            current.query(`UPDATE movements SET category = 'RENT' WHERE id = $1`, [ids.movement]),
            /ck_movements_categoria_propia/,
        );
        await assert.rejects(
            current.query(`DELETE FROM categorias_propias WHERE id = $1`, [household]),
            /fk_(gastos|presupuestos)_categoria_propia/,
        );
    } finally {
        await current.destroy();
    }
});
