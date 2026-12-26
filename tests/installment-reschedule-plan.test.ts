import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { civilToIso } from "../src/domain/civil-date.js";
import type { Account } from "../src/domain/entities/account.js";
import { Movement } from "../src/domain/entities/movement.js";
import { MovementType, PurchaseCycle } from "../src/domain/enums.js";
import { InstallmentRescheduleError } from "../src/domain/errors.js";
import { Money } from "../src/domain/value-objects/money.js";
import { datesOf, money, movementsAfter, noon, reschedule, scenario } from "./support/reschedule-world.js";

const nextOf = (plan: ReturnType<typeof reschedule>): string | null =>
    plan.purchase.nextChargeDate === null ? null : civilToIso(plan.purchase.nextChargeDate);

const sum = (account: Account): number => money(account).reduce((total, cents) => total + cents, 0);

const conflicts = (run: () => unknown, message: string): void => {
    assert.throws(run, (error: unknown) => error instanceof InstallmentRescheduleError && error.message === message);
};

void test("R4, R5, R7: ejemplo del humano: mueve en sitio, deshace la tercera y no cambia saldo mas reserva", () => {
    const world = scenario({ start: "2026-11-15", today: "2026-12-25" });
    assert.deepEqual(datesOf(world.movements), ["2026-11-15", "2026-11-18", "2026-12-18"]);
    const plan = reschedule(world, "2026-11-18");

    assert.deepEqual(datesOf(movementsAfter(world.movements, plan)), ["2026-11-18", "2026-12-18"]);
    assert.deepEqual(
        plan.saved.map((movement) => movement.id),
        world.movements.slice(0, 2).map((movement) => movement.id),
    );
    assert.deepEqual(plan.changes, {
        moved: [
            { installmentNumber: 1, amountInCents: 1_000, from: "2026-11-15", to: "2026-11-18" },
            { installmentNumber: 2, amountInCents: 1_000, from: "2026-11-18", to: "2026-12-18" },
        ],
        removed: [{ installmentNumber: 3, amountInCents: 1_000, date: "2026-12-18" }],
        created: [],
    });
    assert.equal(plan.purchase.paidInstallments, 2);
    assert.equal(nextOf(plan), "2027-01-18");
    assert.deepEqual(money(plan.account), [2_000, 4_000]);
    assert.equal(sum(plan.account), sum(world.account));
    // La simulacion no toca los originales.
    assert.equal(world.purchase.paidInstallments, 3);
    assert.deepEqual(money(world.account), [3_000, 3_000]);
    assert.deepEqual(plan.events, []);
});

void test("R6, R14: adelantar el asiento carga en la misma operacion las vencidas que faltaban", () => {
    const world = scenario({ start: "2026-12-20", today: "2026-12-25" });
    assert.equal(world.purchase.paidInstallments, 1);
    const plan = reschedule(world, "2026-11-20");
    assert.deepEqual(plan.changes.created, [{ installmentNumber: 2, amountInCents: 1_000, date: "2026-12-18" }]);
    assert.deepEqual(
        plan.changes.moved.map((charge) => charge.to),
        ["2026-11-20"],
    );
    assert.deepEqual(money(plan.account), [2_000, 4_000]);
    assert.equal(nextOf(plan), "2027-01-18");
    const [event] = plan.events;
    assert.deepEqual(
        [event.payload?.installmentNumber, event.before?.paidInstallments, event.after?.paidInstallments],
        [2, 1, 2],
    );
});

void test("R4, R5: un asiento futuro deshace todo y vuelve a reservarlo", () => {
    const world = scenario({ start: "2026-12-25" });
    const plan = reschedule(world, "2027-01-10");
    assert.deepEqual(
        plan.changes.removed.map((charge) => charge.installmentNumber),
        [1],
    );
    assert.equal(plan.purchase.paidInstallments, 0);
    assert.equal(nextOf(plan), "2027-01-10");
    assert.deepEqual(money(plan.account), [0, 6_000]);
});

void test("R2, R9, R17: nacer liquidada con asiento 30 dias atras y corregirla despues la reactiva", () => {
    const world = scenario({ start: "2026-12-25", total: 2, posted: "2026-11-25" });
    assert.equal(world.purchase.status, "SETTLED");
    assert.deepEqual(datesOf(world.movements), ["2026-11-25", "2026-12-18"]);
    const plan = reschedule(world, null);
    assert.equal(plan.purchase.status, "ACTIVE");
    assert.equal(plan.purchase.paidInstallments, 1);
    assert.deepEqual(money(plan.account), [1_000, 1_000]);
    assert.equal(nextOf(plan), "2027-01-18");
});

void test("R2: el alta carga hasta tres vencidas en febrero y ninguna con asiento futuro", () => {
    const past = scenario({ cut: 31, start: "2027-03-01", posted: "2027-01-30" });
    assert.deepEqual(datesOf(past.movements), ["2027-01-30", "2027-01-31", "2027-02-28"]);
    assert.equal(past.purchase.paidInstallments, 3);
    const future = scenario({ start: "2026-12-25", posted: "2026-12-30" });
    assert.deepEqual(future.movements, []);
    assert.equal(future.purchase.paidInstallments, 0);
    assert.deepEqual(money(future.account), [0, 6_000]);
});

void test("R9: una liquidada de 2, 3 y 4 meses solo por cargos admite el cambio; con adelanto no", () => {
    for (const total of [2, 3, 4]) {
        const world = scenario({ start: "2026-09-01", total, today: "2026-12-25" });
        assert.equal(world.purchase.status, "SETTLED", String(total));
        const plan = reschedule(world, "2026-09-25");
        assert.equal(plan.purchase.status, "SETTLED", String(total));
        assert.equal(plan.changes.moved.length, total);
        const later = reschedule(world, "2026-09-25", "2026-09-26");
        assert.equal(later.purchase.status, "ACTIVE", String(total));
        assert.equal(later.purchase.paidInstallments, 1);
        assert.deepEqual(money(later.account), [1_000, (total - 1) * 1_000]);
    }
    const advanced = scenario({ start: "2026-12-20" });
    advanced.purchase.advanceInstallments(5);
    conflicts(() => reschedule(advanced, "2026-12-01"), "the purchase has advanced installments");
});

void test("R15: NEXT y CLOSING dan una mensualidad por ciclo con el asiento en el dia del corte", () => {
    const expected = new Map([
        [PurchaseCycle.NEXT, ["2026-10-18", "2026-11-18", "2026-12-18"]],
        [PurchaseCycle.CLOSING, ["2026-10-18", "2026-10-19", "2026-11-19", "2026-12-19"]],
    ]);
    for (const [cycle, dates] of expected) {
        const world = scenario({ cycle, start: "2026-10-25", today: "2026-12-25" });
        const plan = reschedule(world, "2026-10-18");
        assert.deepEqual(datesOf(movementsAfter(world.movements, plan)), dates, cycle);
    }
});

void test("R15: cortes 29, 30 y 31 y febrero dan una fecha por mes", () => {
    const expected = new Map([
        [29, ["2027-01-15", "2027-01-29", "2027-02-28", "2027-03-29", "2027-04-29"]],
        [30, ["2027-01-15", "2027-01-30", "2027-02-28", "2027-03-30", "2027-04-30"]],
        [31, ["2027-01-15", "2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]],
    ]);
    for (const [cut, dates] of expected) {
        const world = scenario({ cut, start: "2027-01-20", today: "2027-04-30" });
        const plan = reschedule(world, "2027-01-15");
        assert.deepEqual(datesOf(movementsAfter(world.movements, plan)), dates, String(cut));
    }
});

const legacy = (purchaseId: string, accountId: string, date: string, billedAtCutOff = true): Movement =>
    Movement.restore({
        id: randomUUID(),
        accountId,
        destinationAccountId: null,
        type: MovementType.EXPENSE,
        amount: Money.fromCents(1_000),
        category: null,
        description: "Cargo",
        date: noon(date),
        createdAt: noon(date),
        installmentPurchaseId: purchaseId,
        billedAtCutOff,
    });

void test("R8, R11: cargos historicos sin numero se numeran por fecha y pasan a la regla nueva al moverse", () => {
    const world = scenario({ start: "2026-11-15", today: "2026-12-25" });
    world.movements = ["2026-12-18", "2026-11-15", "2026-11-18"].map((date) =>
        legacy(world.purchase.id, world.account.id, date),
    );
    const plan = reschedule(world, "2026-11-18");
    assert.deepEqual(
        plan.saved.map((movement) => [movement.installmentNumber, movement.billedAtCutOff]),
        [
            [1, false],
            [2, false],
        ],
    );
    assert.deepEqual(datesOf(plan.removed), ["2026-12-18"]);
});

void test("R4, R7: con una sola mensualidad y repitiendo el cambio no queda nada por hacer", () => {
    const world = scenario({ start: "2026-12-25", total: 1 });
    assert.equal(world.purchase.status, "SETTLED");
    const plan = reschedule(world, "2026-12-10");
    assert.equal(plan.purchase.status, "SETTLED");
    assert.deepEqual(datesOf(movementsAfter(world.movements, plan)), ["2026-12-10"]);

    const again = reschedule(
        { ...world, purchase: plan.purchase, account: plan.account, movements: movementsAfter(world.movements, plan) },
        "2026-12-10",
    );
    assert.equal(again.changed, false);
    assert.deepEqual(again.changes, { moved: [], removed: [], created: [] });
    assert.deepEqual(again.saved, []);
    assert.equal(reschedule(world, "2026-12-25").changed, false, "el dia de compra equivale a null");
});

void test("R8: cancelada, con adelanto, sin corte y cargos incompletos responden con su conflicto", () => {
    const cancelled = scenario({ start: "2026-12-20" });
    cancelled.purchase.cancel();
    conflicts(() => reschedule(cancelled, "2026-12-01"), "the purchase is cancelled");
    assert.equal(reschedule(cancelled, "2026-12-20").changed, false, "sin cambio efectivo no hay guardas");

    const partial = scenario({ start: "2026-12-20" });
    partial.purchase.prepayAmount(Money.fromCents(500));
    conflicts(() => reschedule(partial, "2026-12-01"), "the purchase has advanced installments");

    const noCut = scenario({ cut: null, start: "2026-12-20" });
    conflicts(() => reschedule(noCut, "2026-12-01"), "the card has no cut-off day");

    const missing = scenario({ start: "2026-11-15", today: "2026-12-25" });
    missing.movements.pop();
    conflicts(() => reschedule(missing, "2026-11-18"), "the charged installments cannot be identified");
});
