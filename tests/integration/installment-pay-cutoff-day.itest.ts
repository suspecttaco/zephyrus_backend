import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { DomainEventType } from "../../src/domain/domain-event-types.js";
import { InstallmentCycleChargedError } from "../../src/domain/errors.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { MAZATLAN, cutoffDayWorld } from "../support/cutoff-day-world.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

async function world(start?: string) {
    const { repos } = await createPostgresBackend(dataSource);
    return cutoffDayWorld(start, repos);
}

const count = async (table: string): Promise<number> =>
    Number((await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM ${table}`))[0].total);

const CUT_OFF_DAY = "2026-12-18T18:00:00Z";

void test("R3 R16: en PostgreSQL el alta carga la primera mensualidad y pagar es 409 sin escribir", async () => {
    const w = await world();
    const owner = await w.user(null, DEMO_USER_ID);
    const card = await w.card(owner);
    const purchase = await w.buy(owner, card.id);
    const state = await w.state(card.id, purchase.id);
    assert.deepEqual(
        [state.balance, state.reserved, state.paid, state.movements, state.next],
        [1_000, 5_000, 1, 1, { year: 2027, month: 1, day: 18 }],
    );
    const [movement] = await w.charges(card.id);
    assert.deepEqual(
        [movement.date.toISOString(), movement.billedAtCutOff],
        [CUT_OFF_DAY.replace("Z", ".000Z"), false],
    );

    const events = await count("eventos_dominio");
    await assert.rejects(w.pay(purchase.id), InstallmentCycleChargedError);
    assert.equal(await count("eventos_dominio"), events);
    assert.deepEqual(await w.state(card.id, purchase.id), state);
});

void test("R7: ocho cargos simultaneos en PostgreSQL cargan una sola mensualidad", async () => {
    const w = await world("2026-12-17T18:00:00Z");
    const owner = await w.user(null, DEMO_USER_ID);
    const card = await w.card(owner);
    const purchase = await w.buy(owner, card.id);
    const results = await Promise.all(Array.from({ length: 8 }, () => w.charge(purchase.id, 2, CUT_OFF_DAY)));
    assert.equal(
        results.reduce((sum, result) => sum + result.charged, 0),
        1,
    );
    const state = await w.state(card.id, purchase.id);
    assert.deepEqual([state.paid, state.movements, state.balance, state.reserved], [2, 2, 2_000, 4_000]);
    const charged = (await w.events()).filter((row) => row.event.type === DomainEventType.INSTALLMENT_PURCHASE_CHARGED);
    assert.equal(charged.length, 2);
});

void test("R5: si el alta falla al guardar el cargo, PostgreSQL no conserva compra, reserva ni eventos", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const w = cutoffDayWorld(CUT_OFF_DAY, {
        ...repos,
        movementRepository: Object.assign(Object.create(repos.movementRepository) as typeof repos.movementRepository, {
            save: () => Promise.reject(new Error("falla movimiento")),
        }),
    });
    const owner = await w.user(null, DEMO_USER_ID);
    const card = await w.card(owner);
    await assert.rejects(w.buy(owner, card.id), /falla movimiento/);
    assert.equal(await count("installment_purchases"), 0);
    assert.equal(await count("movements"), 0);
    assert.equal(await count("eventos_dominio"), 0);
    const stored = await repos.accountRepository.findById(card.id);
    assert.deepEqual([stored?.currentBalance.amountInCents, stored?.installmentReserved.amountInCents], [0, 0]);
});

void test("R1 R18: con zona Mazatlan en PostgreSQL la apertura empieza a las 07:00Z", async () => {
    const w = await world("2026-12-17T18:00:00Z");
    const owner = await w.user(MAZATLAN, OTHER_USER_ID);
    const card = await w.card(owner);
    const purchase = await w.buy(owner, card.id);
    assert.deepEqual(await w.charge(purchase.id, 2, "2026-12-18T06:59:00Z"), { charged: 0 });
    assert.deepEqual(await w.charge(purchase.id, 2, "2026-12-18T07:00:00Z"), { charged: 1 });
});
