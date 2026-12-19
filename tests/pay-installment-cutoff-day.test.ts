import { test } from "node:test";
import assert from "node:assert/strict";
import { INSTALLMENT_CHARGE_JOB } from "../src/application/installment-charge-job.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { InstallmentCycleChargedError, InvalidInstallmentPurchaseError } from "../src/domain/errors.js";
import { PurchaseCycle } from "../src/domain/enums.js";
import { MAZATLAN, MEXICO, cutoffDayWorld } from "./support/cutoff-day-world.js";
import type { CutoffDayWorld } from "./support/cutoff-day-world.js";

const CLOSING = "an installment of this purchase was already charged for the cycle that closes today";
const CYCLE = "the installment of the current cycle is already charged";

const rejection = (reason: "CYCLE_CHARGED" | "CHARGED_FOR_CLOSING_CYCLE", message: string) => (error: unknown) => {
    assert.ok(error instanceof InstallmentCycleChargedError);
    assert.equal(error.reason, reason);
    assert.equal(error.message, message);
    return true;
};

const closing = rejection("CHARGED_FOR_CLOSING_CYCLE", CLOSING);
const cycle = rejection("CYCLE_CHARGED", CYCLE);

const paidEvents = async (world: CutoffDayWorld) =>
    (await world.events()).filter((row) => row.event.type === DomainEventType.INSTALLMENT_PURCHASE_PAID);

async function cardWithPurchase(world: CutoffDayWorld, zone: string | null = null, overrides = {}) {
    const owner = await world.user(zone);
    const card = await world.card(owner);
    const purchase = await world.buy(owner, card.id, overrides);
    return { owner, card, purchase };
}

void test("R1 R6: compra del 18 dic con NEXT se paga el mismo dia: movimiento, saldo, reserva, calendario, evento y deudas", async () => {
    const world = cutoffDayWorld();
    const { owner, card, purchase } = await cardWithPurchase(world);
    assert.deepEqual(purchase.nextChargeDate, { year: 2027, month: 1, day: 18 });
    assert.equal((await world.state(card.id, purchase.id)).balance, 0);

    const movement = await world.pay(owner, purchase.id);
    assert.equal(movement.installmentNumber, 1);
    assert.equal(movement.amount.amountInCents, 1_000);
    assert.equal(movement.date.toISOString(), "2026-12-18T18:00:00.000Z");
    assert.deepEqual(await world.state(card.id, purchase.id), {
        balance: 1_000,
        reserved: 5_000,
        movements: 1,
        events: 2,
        syncCalls: 1,
        paid: 1,
        advanced: 0,
        remaining: 5,
        next: { year: 2027, month: 2, day: 18 },
    });
    const events = await paidEvents(world);
    assert.equal(events.length, 1);
    assert.equal(events[0].event.aggregateId, purchase.id);
});

void test("R3 R7: el segundo pago del dia del corte es 409 con motivo de cierre y no escribe nada", async () => {
    const world = cutoffDayWorld();
    const { owner, card, purchase } = await cardWithPurchase(world);
    await world.pay(owner, purchase.id);
    const before = await world.state(card.id, purchase.id);
    await assert.rejects(world.pay(owner, purchase.id), closing);
    assert.deepEqual(await world.state(card.id, purchase.id), before);
    assert.equal((await paidEvents(world)).length, 1);
});

void test("R3: compra del 17 dic con primer cargo el 18 dic: pagar el 18 y segundo clic 409; el 19 dic vuelve a ser pagable", async () => {
    const world = cutoffDayWorld("2026-12-17T18:00:00Z");
    const { owner, card, purchase } = await cardWithPurchase(world);
    assert.deepEqual(purchase.nextChargeDate, { year: 2026, month: 12, day: 18 });
    world.at("2026-12-18T18:00:00Z");
    await world.pay(owner, purchase.id);
    const before = await world.state(card.id, purchase.id);
    await assert.rejects(world.pay(owner, purchase.id), closing);
    assert.deepEqual(await world.state(card.id, purchase.id), before);
    world.at("2026-12-19T18:00:00Z");
    assert.equal((await world.pay(owner, purchase.id)).installmentNumber, 2);
});

void test("R2: la ventana del 18 dic al 18 ene es pagable sin cargo previo y a partir del cargo es 409 hasta el siguiente corte", async () => {
    for (const iso of [
        "2026-12-18T18:00:00Z",
        "2026-12-19T18:00:00Z",
        "2026-12-31T18:00:00Z",
        "2027-01-01T18:00:00Z",
        "2027-01-17T18:00:00Z",
        "2027-01-18T18:00:00Z",
    ]) {
        const world = cutoffDayWorld();
        const { owner, purchase } = await cardWithPurchase(world);
        world.at(iso);
        assert.equal((await world.pay(owner, purchase.id)).installmentNumber, 1, iso);
        const cutOffDay = iso.startsWith("2026-12-18") || iso.startsWith("2027-01-18");
        await assert.rejects(world.pay(owner, purchase.id), cutOffDay ? closing : cycle, iso);
    }
});

void test("R5: CLOSING, corte 13 y otros dias conservan el comportamiento vigente", async () => {
    const world = cutoffDayWorld();
    const owner = await world.user();
    const closingCard = await world.card(owner, { cycle: PurchaseCycle.CLOSING });
    const closingPurchase = await world.buy(owner, closingCard.id);
    assert.deepEqual(closingPurchase.nextChargeDate, { year: 2026, month: 12, day: 18 });
    assert.equal((await world.pay(owner, closingPurchase.id)).installmentNumber, 1);
    await assert.rejects(world.pay(owner, closingPurchase.id), closing);

    const otherCard = await world.card(owner, { cutOffDay: 13 });
    const otherPurchase = await world.buy(owner, otherCard.id);
    assert.deepEqual(otherPurchase.nextChargeDate, { year: 2027, month: 1, day: 13 });
    assert.equal((await world.pay(owner, otherPurchase.id)).installmentNumber, 1);
    await assert.rejects(world.pay(owner, otherPurchase.id), cycle);
});

void test("R6: tras pagar el 18 dic el barrido y el cargo automatico del 18 ene no encuentran nada que cargar", async () => {
    const world = cutoffDayWorld();
    const { owner, card, purchase } = await cardWithPurchase(world);
    await world.pay(owner, purchase.id);
    const before = await world.state(card.id, purchase.id);
    assert.deepEqual(await world.sweep("2027-01-18T18:00:00Z"), { found: 0, enqueued: 0, duplicates: 0, failed: 0 });
    assert.equal(world.queue.recorded.filter((job) => job.name === INSTALLMENT_CHARGE_JOB).length, 0);
    assert.deepEqual(await world.charge(purchase.id, 1, "2027-01-18T18:00:00Z"), { charged: 0 });
    assert.deepEqual(await world.charge(purchase.id, 2, "2027-01-18T18:00:00Z"), { charged: 0 });
    assert.deepEqual(await world.state(card.id, purchase.id), before);
});

void test("R6: barrido primero y pagar despues el 18 dic: 409 de cierre; pagar primero y job con numero obsoleto: charged 0", async () => {
    const world = cutoffDayWorld("2026-12-17T18:00:00Z");
    const { owner, card, purchase } = await cardWithPurchase(world);
    world.at("2026-12-18T18:00:00Z");
    assert.deepEqual(await world.charge(purchase.id, 1, "2026-12-18T18:00:00Z"), { charged: 1 });
    await assert.rejects(world.pay(owner, purchase.id), closing);
    assert.equal((await world.charges(card.id)).length, 1);

    const second = cutoffDayWorld("2026-12-17T18:00:00Z");
    const mine = await cardWithPurchase(second);
    second.at("2026-12-18T18:00:00Z");
    await second.pay(mine.owner, mine.purchase.id);
    assert.deepEqual(await second.charge(mine.purchase.id, 1, "2026-12-18T18:00:00Z"), { charged: 0 });
    assert.equal((await second.charges(mine.card.id)).length, 1);
});

void test("R6: el adelanto de mensualidades despues del pago no toca la mensualidad vigente ni el calendario", async () => {
    const world = cutoffDayWorld();
    const { owner, card, purchase } = await cardWithPurchase(world);
    await world.pay(owner, purchase.id);
    await world.advance(owner, purchase.id, 2);
    const state = await world.state(card.id, purchase.id);
    assert.deepEqual([state.paid, state.advanced, state.remaining], [1, 2, 3]);
    assert.deepEqual(state.next, { year: 2027, month: 2, day: 18 });
});

void test("R6: compra con mensualidades adelantadas y ninguna programada el dia del corte: pagar la programada no cambia advancedInstallments", async () => {
    const world = cutoffDayWorld();
    const { owner, card, purchase } = await cardWithPurchase(world);
    await world.advance(owner, purchase.id, 2);
    const advanced = await world.state(card.id, purchase.id);
    assert.deepEqual([advanced.paid, advanced.advanced, advanced.remaining], [0, 2, 4]);
    assert.deepEqual(advanced.next, { year: 2027, month: 1, day: 18 });
    const reservedBefore = advanced.reserved ?? 0;
    const balanceBefore = advanced.balance ?? 0;

    const movement = await world.pay(owner, purchase.id);
    assert.equal(movement.installmentNumber, 1);
    const state = await world.state(card.id, purchase.id);
    assert.deepEqual([state.paid, state.advanced, state.remaining], [1, 2, 3]);
    assert.deepEqual(state.next, { year: 2027, month: 2, day: 18 });
    assert.equal(state.balance, balanceBefore + 1_000);
    assert.equal(state.reserved, reservedBefore - 1_000);
    await assert.rejects(world.pay(owner, purchase.id), closing);
});

void test("R6: con todas menos una adelantadas, pagar la programada el dia del corte liquida la compra", async () => {
    const world = cutoffDayWorld();
    const { owner, card, purchase } = await cardWithPurchase(world, null, { totalInstallments: 3 });
    await world.advance(owner, purchase.id, 2);
    await world.pay(owner, purchase.id);
    const stored = await world.repos.installmentPurchaseRepository.findById(purchase.id);
    assert.equal(stored?.status, "SETTLED");
    assert.deepEqual([stored.paidInstallments, stored.advancedInstallments, stored.remainingInstallments], [1, 2, 0]);
    assert.equal((await world.state(card.id, purchase.id)).reserved, 0);
    await assert.rejects(world.pay(owner, purchase.id), InvalidInstallmentPurchaseError);
});

void test("R6: la sincronizacion de deudas se llama una vez por pago y repetirla no duplica nada", async () => {
    const world = cutoffDayWorld();
    const { owner, purchase } = await cardWithPurchase(world);
    await world.pay(owner, purchase.id);
    assert.deepEqual(world.syncCalls, [purchase.id]);
    await assert.rejects(world.pay(owner, purchase.id), closing);
    assert.deepEqual(world.syncCalls, [purchase.id]);
});

void test("R3 R9: dos mensualidades: pagar la 1 el dia del corte y la 2 el dia siguiente", async () => {
    const world = cutoffDayWorld();
    const { owner, card, purchase } = await cardWithPurchase(world, null, { totalInstallments: 2 });
    assert.equal((await world.pay(owner, purchase.id)).installmentNumber, 1);
    await assert.rejects(world.pay(owner, purchase.id), closing);
    world.at("2026-12-19T18:00:00Z");
    await assert.rejects(world.pay(owner, purchase.id), cycle);
    world.at("2027-01-19T18:00:00Z");
    assert.equal((await world.pay(owner, purchase.id)).installmentNumber, 2);
    assert.equal((await world.state(card.id, purchase.id)).reserved, 0);
});

void test("R9 fila 17: la compra de una mensualidad se liquida y el segundo pago es 409 de compra no activa sin motivo de ciclo", async () => {
    const world = cutoffDayWorld();
    const { owner, card, purchase } = await cardWithPurchase(world, null, { totalInstallments: 1 });
    await world.pay(owner, purchase.id);
    await assert.rejects(world.pay(owner, purchase.id), (error) => {
        assert.ok(error instanceof InvalidInstallmentPurchaseError);
        assert.ok(!(error instanceof InstallmentCycleChargedError));
        return true;
    });
    assert.equal((await world.state(card.id, purchase.id)).balance, 1_000);
});

async function boughtOn18(world: CutoffDayWorld, zone: string | null) {
    const owner = await world.user(zone);
    const card = await world.card(owner);
    const purchase = await world.buy(owner, card.id);
    return { owner, card, purchase };
}

void test("R13 filas 22-24: compra del 18 dic civil con NEXT: 409 de ciclo a las 23:59 del 17 y pagable desde las 00:00 del 18 en cada zona", async () => {
    const cases: [string, string, string][] = [
        [MEXICO, "2026-12-18T05:59:00Z", "2026-12-18T06:00:00Z"],
        [MAZATLAN, "2026-12-18T06:59:00Z", "2026-12-18T07:00:00Z"],
    ];
    for (const [zone, before, after] of cases) {
        const world = cutoffDayWorld(after);
        const { owner, card, purchase } = await boughtOn18(world, zone);
        assert.deepEqual(purchase.nextChargeDate, { year: 2027, month: 1, day: 18 }, zone);
        world.at(before);
        await assert.rejects(world.pay(owner, purchase.id), cycle, `${zone} ${before}`);
        assert.equal((await world.charges(card.id)).length, 0);
        world.at(after);
        assert.equal((await world.pay(owner, purchase.id)).installmentNumber, 1, `${zone} ${after}`);
    }
});

void test("R13 fila 25: el mismo instante 06:30Z es pagable en Mexico_City y 409 de ciclo en Mazatlan", async () => {
    const world = cutoffDayWorld("2026-12-18T12:00:00Z");
    const mexico = await boughtOn18(world, MEXICO);
    const mazatlan = await boughtOn18(world, MAZATLAN);
    world.at("2026-12-18T06:30:00Z");
    assert.equal((await world.pay(mexico.owner, mexico.purchase.id)).installmentNumber, 1);
    await assert.rejects(world.pay(mazatlan.owner, mazatlan.purchase.id), cycle);
    assert.equal((await world.charges(mazatlan.card.id)).length, 0);
});

void test("R13 fila 26: alta a las 06:30Z y pago a las 07:00Z: Mazatlan compra del 17 (regla vigente) y Mexico_City compra del 18 NEXT; segundo clic 409 de cierre en ambos", async () => {
    const world = cutoffDayWorld("2026-12-18T06:30:00Z");
    const mazatlan = await boughtOn18(world, MAZATLAN);
    const mexico = await boughtOn18(world, MEXICO);
    assert.deepEqual(mazatlan.purchase.nextChargeDate, { year: 2026, month: 12, day: 18 });
    assert.deepEqual(mexico.purchase.nextChargeDate, { year: 2027, month: 1, day: 18 });
    world.at("2026-12-18T07:00:00Z");
    for (const side of [mazatlan, mexico]) {
        assert.equal((await world.pay(side.owner, side.purchase.id)).installmentNumber, 1);
        await assert.rejects(world.pay(side.owner, side.purchase.id), closing);
    }
});

void test("R13 fila 27-28: ultimo dia de la ventana (23:59 del 18 ene) es pagable y a las 00:00 del 19 ene tambien, en cada zona", async () => {
    const edges: [string, string, string][] = [
        [MEXICO, "2027-01-19T05:59:00Z", "2027-01-19T06:00:00Z"],
        [MAZATLAN, "2027-01-19T06:59:00Z", "2027-01-19T07:00:00Z"],
    ];
    for (const [zone, lastMinute, nextDay] of edges) {
        const last = cutoffDayWorld();
        const bought = await boughtOn18(last, zone);
        last.at(lastMinute);
        assert.equal((await last.pay(bought.owner, bought.purchase.id)).installmentNumber, 1, `${zone} ${lastMinute}`);

        const later = cutoffDayWorld();
        const lateBought = await boughtOn18(later, zone);
        later.at(nextDay);
        assert.equal(
            (await later.pay(lateBought.owner, lateBought.purchase.id)).installmentNumber,
            1,
            `${zone} ${nextDay}`,
        );

        const swept = cutoffDayWorld();
        const sweptBought = await boughtOn18(swept, zone);
        swept.at(nextDay);
        assert.deepEqual(await swept.charge(sweptBought.purchase.id, 1, nextDay), { charged: 1 });
        await swept.pay(sweptBought.owner, sweptBought.purchase.id);
        assert.equal(
            (await swept.charges(sweptBought.card.id))
                .map((row) => row.installmentNumber)
                .sort()
                .join(),
            "1,2",
            zone,
        );
    }
});

void test("R6 R13 fila 29: pago a mano y barrido en el mismo minuto del 18 ene: un solo cargo", async () => {
    for (const order of ["pay-first", "charge-first"] as const) {
        const world = cutoffDayWorld();
        const { owner, card, purchase } = await boughtOn18(world, MAZATLAN);
        const minute = "2027-01-18T07:00:00Z";
        world.at(minute);
        if (order === "pay-first") {
            await world.pay(owner, purchase.id);
            assert.deepEqual(await world.charge(purchase.id, 1, minute), { charged: 0 });
        } else {
            assert.deepEqual(await world.charge(purchase.id, 1, minute), { charged: 1 });
            await assert.rejects(world.pay(owner, purchase.id), closing);
        }
        assert.equal((await world.charges(card.id)).length, 1, order);
        const stored = await world.repos.installmentPurchaseRepository.findById(purchase.id);
        assert.equal(stored?.paidInstallments, 1);
    }
});

void test("R13 fila 30: pago a las 23:30 locales del 18 dic en Mazatlan es pagable; el mismo instante en Mexico_City ya es 19 dic", async () => {
    const world = cutoffDayWorld("2026-12-18T12:00:00Z");
    const mazatlan = await boughtOn18(world, MAZATLAN);
    const mexico = await boughtOn18(world, MEXICO);
    world.at("2026-12-19T06:30:00Z");
    assert.equal((await world.pay(mazatlan.owner, mazatlan.purchase.id)).installmentNumber, 1);
    assert.equal((await world.pay(mexico.owner, mexico.purchase.id)).installmentNumber, 1);
    await assert.rejects(world.pay(mazatlan.owner, mazatlan.purchase.id), closing);
    await assert.rejects(world.pay(mexico.owner, mexico.purchase.id), cycle);
});
