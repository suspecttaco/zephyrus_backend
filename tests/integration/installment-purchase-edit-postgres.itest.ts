import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { migrations } from "../../src/infrastructure/postgres/migrations/index.js";
import { migrateToLatest, revertLastMigration } from "../../src/infrastructure/postgres/migrator.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { DEMO_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import { connectTestDataSource, openTestDataSource } from "./postgres-test-support.js";

const NAME = "InstallmentPurchaseEdit1793789220000";
const AT = "2026-12-29T12:00:00Z";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

const rows = async (source: DataSource, sql: string): Promise<unknown[]> =>
    (await source.query<Record<string, unknown>[]>(sql)).map((row) => Object.values(row));

const schemaOf = async (source: DataSource): Promise<unknown> => ({
    columns: await rows(
        source,
        `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
         WHERE table_schema = 'public' ORDER BY 1, 2`,
    ),
    indexes: await rows(source, `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`),
    constraints: await rows(
        source,
        `SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
         WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2`,
    ),
});

async function seedPrevious(source: DataSource) {
    await seedFixtures(createPostgresRepositories(source));
    const ids = { account: randomUUID(), purchase: randomUUID(), movement: randomUUID() };
    await source.query<unknown[]>(
        `INSERT INTO accounts (id, user_id, name, type, balance_cents, credit_limit_cents, cut_off_day, created_at)
         VALUES ($1, $2, 'Tarjeta', 'CREDIT', 1000, 100000, 15, $3)`,
        [ids.account, DEMO_USER_ID, AT],
    );
    await source.query<unknown[]>(
        `INSERT INTO installment_purchases (id, account_id, description, total_amount_cents, total_installments,
            paid_installments, advanced_installments, monthly_payment_cents, active, charge_day, start_date, created_at)
         VALUES ($1, $2, 'Laptop', 6000, 6, 1, 0, 1000, true, 15, $3, $3)`,
        [ids.purchase, ids.account, AT],
    );
    await source.query<unknown[]>(
        `INSERT INTO movements (id, account_id, type, amount_cents, description, date, created_at, installment_purchase_id,
            installment_number, es_prestamo_efectivo, billed_at_cut_off)
         VALUES ($1, $2, 'EXPENSE', 1000, 'Cargo de mensualidad 1/6: Laptop', $3, $3, $4, 1, false, false)`,
        [ids.movement, ids.account, AT, ids.purchase],
    );
    return ids;
}

const records = async (source: DataSource) => ({
    purchases: await rows(
        source,
        `SELECT id, description, total_amount_cents, paid_installments, monthly_payment_cents FROM installment_purchases`,
    ),
    movements: await rows(source, `SELECT id, category, amount_cents, description FROM movements`),
    accounts: await rows(source, `SELECT id, balance_cents, installment_reserved_cents FROM accounts ORDER BY id`),
});

void test("N102 R24, R27: up, down y up sobre datos previos no tocan filas y el down quita evento y categoria", async () => {
    const index = migrations.findIndex((migration) => new migration().name === NAME);
    const previous = await connectTestDataSource({ dropSchema: true, migrations: migrations.slice(0, index) });
    await migrateToLatest(previous);
    const schema = await schemaOf(previous);
    const ids = await seedPrevious(previous);
    const seeded = await records(previous);
    await previous.destroy();

    const current = await connectTestDataSource({ migrations: migrations.slice(0, index + 1) });
    try {
        assert.deepEqual(await migrateToLatest(current), [NAME]);
        assert.deepEqual(await records(current), seeded);
        assert.deepEqual(await rows(current, `SELECT category, categoria_propia_id FROM installment_purchases`), [
            [null, null],
        ]);
        await assert.rejects(
            current.query(`UPDATE installment_purchases SET category = 'COMIDA'`),
            /ck_installment_purchases_category/,
        );
        const custom = randomUUID();
        await current.query(
            `INSERT INTO categorias_propias (id, usuario_id, nombre, creado_en, actualizado_en) VALUES ($1, $2, 'Mascotas', $3, $3)`,
            [custom, DEMO_USER_ID, AT],
        );
        await assert.rejects(
            current.query(`UPDATE installment_purchases SET categoria_propia_id = $1`, [custom]),
            /ck_installment_purchases_categoria_propia/,
        );
        await current.query(`UPDATE installment_purchases SET category = 'OTHER', categoria_propia_id = $1`, [custom]);
        await current.query(`UPDATE movements SET category = 'OTHER', categoria_propia_id = $1`, [custom]);
        await assert.rejects(
            current.query(`DELETE FROM categorias_propias WHERE id = $1`, [custom]),
            /fk_(installment_purchases|movements)_categoria_propia/,
        );
        const event = `INSERT INTO eventos_dominio (id, tipo, agregado, agregado_id, actor_id, payload, ocurrido_en)
             VALUES ($1, 'installment_purchase.updated', 'installment_purchase', $2, $3, '{}', $4)`;
        await current.query(event, [randomUUID(), ids.purchase, DEMO_USER_ID, AT]);

        assert.equal(await revertLastMigration(current), NAME);
        assert.deepEqual(await schemaOf(current), schema);
        assert.deepEqual(await rows(current, `SELECT count(*)::int FROM eventos_dominio`), [[0]]);
        assert.deepEqual(await rows(current, `SELECT categoria_propia_id FROM movements`), [[custom]]);
        await assert.rejects(
            current.query(event, [randomUUID(), ids.purchase, DEMO_USER_ID, AT]),
            /ck_eventos_dominio_tipo/,
        );

        assert.deepEqual(await migrateToLatest(current), [NAME]);
        assert.deepEqual(await rows(current, `SELECT category, categoria_propia_id FROM installment_purchases`), [
            [null, null],
        ]);
        assert.deepEqual((await records(current)).purchases, seeded.purchases);
    } finally {
        await current.destroy();
    }
});
