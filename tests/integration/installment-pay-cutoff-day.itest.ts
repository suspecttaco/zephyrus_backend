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

void test("R1 R3: en PostgreSQL la compra del 18 dic con NEXT se paga el dia del corte y el segundo pago es 409 sin escribir", async () => {
    const w = await world();
    const owner = await w.user(null, DEMO_USER_ID);
    const card = await w.card(owner);
    const purchase = await w.buy(owner, card.id);
    const movement = await w.pay(owner, purchase.id);
    assert.equal(movement.installmentNumber, 1);
    const state = await w.state(card.id, purchase.id);
    assert.deepEqual(
        [state.balance, state.reserved, state.paid, state.movements, state.next],
        [1_000, 5_000, 1, 1, { year: 2027, month: 2, day: 18 }],
    );

    const movements = await count("movements");
    const events = await count("eventos_dominio");
    await assert.rejects(w.pay(owner, purchase.id), (error) => {
        assert.ok(error instanceof InstallmentCycleChargedError);
        assert.equal(error.reason, "CHARGED_FOR_CLOSING_CYCLE");
        return true;
    });
    assert.equal(await count("movements"), movements);
    assert.equal(await count("eventos_dominio"), events);
    assert.deepEqual(await w.state(card.id, purchase.id), state);
});

for (const [name, boughtAt] of [
    ["compra del 17 con primer cargo hoy", "2026-12-17T18:00:00Z"],
    ["compra de hoy con primer cargo el siguiente corte", CUT_OFF_DAY],
] as const) {
    void test(`R4: ocho pagar simultaneos en PostgreSQL (${name}): una sola mensualidad y un solo movimiento`, async () => {
        const w = await world(boughtAt);
        const owner = await w.user(null, DEMO_USER_ID);
        const card = await w.card(owner);
        const purchase = await w.buy(owner, card.id);
        w.at(CUT_OFF_DAY);
        const results = await Promise.allSettled(Array.from({ length: 8 }, () => w.pay(owner, purchase.id)));
        assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
        for (const result of results) {
            if (result.status === "rejected") assert.ok(result.reason instanceof InstallmentCycleChargedError);
        }
        const state = await w.state(card.id, purchase.id);
        assert.deepEqual([state.paid, state.movements, state.balance, state.reserved], [1, 1, 1_000, 5_000]);
        const paidEvents = (await w.events()).filter(
            (row) => row.event.type === DomainEventType.INSTALLMENT_PURCHASE_PAID,
        );
        assert.equal(paidEvents.length, 1);
        assert.deepEqual(
            (await w.charges(card.id)).map((row) => row.installmentNumber),
            [1],
        );
    });
}

void test("R6: pagar y el cargo automatico intercalados en PostgreSQL cargan una sola mensualidad en cualquier orden", async () => {
    for (let round = 0; round < 4; round += 1) {
        const w = await world("2026-12-17T18:00:00Z");
        const owner = await w.user(null, DEMO_USER_ID);
        const card = await w.card(owner);
        const purchase = await w.buy(owner, card.id);
        w.at(CUT_OFF_DAY);
        await Promise.allSettled([
            w.pay(owner, purchase.id),
            w.charge(purchase.id, 1, CUT_OFF_DAY),
            w.pay(owner, purchase.id),
            w.charge(purchase.id, 1, CUT_OFF_DAY),
        ]);
        assert.deepEqual(
            (await w.charges(card.id)).map((row) => row.installmentNumber),
            [1],
            `ronda ${String(round)}`,
        );
        const state = await w.state(card.id, purchase.id);
        assert.deepEqual([state.paid, state.balance, state.reserved], [1, 1_000, 5_000]);
    }
});

void test("R6: tras pagar el dia del corte el barrido del 18 ene no encuentra nada", async () => {
    const w = await world();
    const owner = await w.user(null, DEMO_USER_ID);
    const card = await w.card(owner);
    const purchase = await w.buy(owner, card.id);
    await w.pay(owner, purchase.id);
    assert.deepEqual(await w.sweep("2027-01-18T18:00:00Z"), { found: 0, enqueued: 0, duplicates: 0, failed: 0 });
    assert.deepEqual(await w.charge(purchase.id, 1, "2027-01-18T18:00:00Z"), { charged: 0 });
});

void test("R13: con zona Mazatlan en PostgreSQL el dia del corte empieza a las 07:00Z", async () => {
    const w = await world("2026-12-18T07:00:00Z");
    const owner = await w.user(MAZATLAN, OTHER_USER_ID);
    const card = await w.card(owner);
    const purchase = await w.buy(owner, card.id);
    assert.deepEqual(purchase.nextChargeDate, { year: 2027, month: 1, day: 18 });
    w.at("2026-12-18T06:59:00Z");
    await assert.rejects(w.pay(owner, purchase.id), (error) => {
        assert.ok(error instanceof InstallmentCycleChargedError);
        assert.equal(error.reason, "CYCLE_CHARGED");
        return true;
    });
    w.at("2026-12-18T07:00:00Z");
    assert.equal((await w.pay(owner, purchase.id)).installmentNumber, 1);
});
