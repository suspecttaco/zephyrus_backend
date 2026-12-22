import { test } from "node:test";
import assert from "node:assert/strict";
import { todayIn } from "../src/application/business-date.js";
import { summarizeInstallmentPurchases } from "../src/application/installments-summary.js";
import type { CivilDate } from "../src/domain/civil-date.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import type { InstallmentPurchaseCount } from "../src/domain/repositories/installment-purchase-repository.js";
import { Money } from "../src/domain/value-objects/money.js";

const VISA = "11111111-1111-4111-8111-111111111111";
const AZUL = "22222222-2222-4222-8222-222222222222";
const NAMES = new Map([
    [VISA, "Visa Oro"],
    [AZUL, "Mastercard Azul"],
]);

const day = (year: number, month: number, date: number): CivilDate => ({ year, month, day: date });

let counter = 0;
function plan(props: {
    accountId?: string;
    id?: string;
    next: CivilDate | null;
    at?: number;
    description?: string;
    total?: number;
    monthly?: number;
    paid?: number;
    advanced?: number;
    partial?: number;
    state?: "ACTIVE" | "SETTLED" | "CANCELLED";
}): InstallmentPurchase {
    counter += 1;
    const state = props.state ?? "ACTIVE";
    const total = props.total ?? 6;
    const monthly = props.monthly ?? 1_000;
    const created = new Date(Date.UTC(2026, 9, 1, 0, 0, props.at ?? counter));
    return InstallmentPurchase.restore({
        id: props.id ?? `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`,
        accountId: props.accountId ?? VISA,
        description: props.description ?? "Laptop",
        totalAmount: Money.fromCents(total * monthly),
        totalInstallments: total,
        paidInstallments: state === "SETTLED" ? total : (props.paid ?? 0),
        advancedInstallments: state === "SETTLED" ? 0 : (props.advanced ?? 0),
        partialPaidInCents: props.partial ?? 0,
        monthlyPayment: Money.fromCents(monthly),
        active: state === "ACTIVE",
        chargeDay: props.next?.day ?? 6,
        nextChargeDate: state === "ACTIVE" ? props.next : null,
        startDate: created,
        createdAt: created,
    });
}

const summarize = (purchases: InstallmentPurchase[], today: CivilDate, counts: InstallmentPurchaseCount[] = []) =>
    summarizeInstallmentPurchases({ purchases, counts, accountNames: NAMES, today });

function mockup() {
    const fridge = plan({
        accountId: AZUL,
        next: day(2026, 12, 29),
        description: "Refrigerador",
        total: 12,
        monthly: 150_000,
    });
    const computer = plan({
        accountId: VISA,
        next: day(2026, 12, 20),
        description: "Equipo de computo",
        total: 10,
        monthly: 50_000,
        paid: 2,
    });
    return { fridge, computer };
}

void test("N83 R12-R15: la maqueta da 2200000, 2 planes, 2 tarjetas, 200000 del mes, proximo 20 dic, siguiente 29 dic y 2 de 22", () => {
    const { fridge, computer } = mockup();
    const summary = summarize([fridge, computer], day(2026, 12, 20));
    assert.equal(summary.totalDebtInCents, 2_200_000);
    assert.equal(summary.activePlans, 2);
    assert.equal(summary.activeCards, 2);
    assert.equal(summary.month, "2026-12");
    assert.equal(summary.monthDueInCents, 200_000);
    assert.equal(summary.monthPlans, 2);
    assert.deepEqual(summary.nextCharge, {
        purchaseId: computer.id,
        accountId: VISA,
        accountName: "Visa Oro",
        description: "Equipo de computo",
        date: "2026-12-20",
        amountInCents: 50_000,
    });
    assert.deepEqual(summary.followingCharge, {
        purchaseId: fridge.id,
        accountId: AZUL,
        accountName: "Mastercard Azul",
        description: "Refrigerador",
        date: "2026-12-29",
        amountInCents: 150_000,
    });
    assert.equal(summary.coveredInstallments, 2);
    assert.equal(summary.totalInstallments, 22);
    assert.deepEqual(summary.counts, {
        active: { purchases: 2, cards: 2 },
        finished: { purchases: 0, cards: 0 },
        all: { purchases: 2, cards: 2 },
    });
});

void test("N83 R12: liquidadas y canceladas no suman dinero ni avance y cuentan en counts.finished y counts.all", () => {
    const { fridge, computer } = mockup();
    const settled = plan({ accountId: VISA, next: null, state: "SETTLED", monthly: 9_000 });
    const cancelled = plan({ accountId: VISA, next: null, state: "CANCELLED", paid: 1, monthly: 9_000 });
    const counts: InstallmentPurchaseCount[] = [
        { accountId: VISA, active: true, count: 1 },
        { accountId: AZUL, active: true, count: 1 },
        { accountId: VISA, active: false, count: 2 },
    ];
    const summary = summarize([fridge, computer, settled, cancelled], day(2026, 12, 20), counts);
    assert.equal(summary.totalDebtInCents, 2_200_000);
    assert.equal(summary.activePlans, 2);
    assert.equal(summary.totalInstallments, 22);
    assert.deepEqual(summary.counts.finished, { purchases: 2, cards: 1 });
    assert.deepEqual(summary.counts.all, { purchases: 4, cards: 2 });
});

void test("N83 R12, R13: el abono parcial de la ultima mensualidad resta de la deuda y del cargo del mes", () => {
    const last = plan({ next: day(2026, 12, 20), total: 3, monthly: 300, paid: 2, partial: 100 });
    const summary = summarize([last], day(2026, 12, 20));
    assert.equal(summary.totalDebtInCents, 200);
    assert.equal(summary.monthDueInCents, 200);
    assert.equal(summary.nextCharge?.amountInCents, 200);
    assert.equal(summary.coveredInstallments, 2);
    assert.equal(summary.totalInstallments, 3);
});

void test("N83 R13: los cargos atrasados cuentan en el mes, los de datos previos sin calendario no y todos suman a la deuda", () => {
    const overdue = plan({ next: day(2026, 12, 1), monthly: 2_000 });
    const legacy = plan({ next: null, monthly: 5_000 });
    const nextMonth = plan({ next: day(2027, 1, 1), monthly: 7_000 });
    const summary = summarize([overdue, legacy, nextMonth], day(2026, 12, 20));
    assert.equal(summary.monthDueInCents, 2_000);
    assert.equal(summary.monthPlans, 1);
    assert.equal(summary.totalDebtInCents, (2_000 + 5_000 + 7_000) * 6);
    assert.equal(summary.nextCharge?.purchaseId, overdue.id);
    assert.equal(summary.followingCharge?.purchaseId, nextMonth.id);
});

void test("N83 R13: el ultimo dia de diciembre 2026, de febrero 2027 y del bisiesto 2028 entra y el primero del mes siguiente no", () => {
    const cases: [CivilDate, CivilDate, CivilDate, string][] = [
        [day(2026, 12, 15), day(2026, 12, 31), day(2027, 1, 1), "2026-12"],
        [day(2027, 2, 10), day(2027, 2, 28), day(2027, 3, 1), "2027-02"],
        [day(2028, 2, 10), day(2028, 2, 29), day(2028, 3, 1), "2028-02"],
    ];
    for (const [today, inside, outside, month] of cases) {
        const summary = summarize(
            [plan({ next: inside, monthly: 1_000 }), plan({ next: outside, monthly: 3_000 })],
            today,
        );
        assert.equal(summary.month, month);
        assert.equal(summary.monthDueInCents, 1_000, month);
        assert.equal(summary.monthPlans, 1, month);
    }
});

void test("N83 R13: entre las 23:00 y las 24:00 del ultimo dia America/Mazatlan sigue en diciembre y America/Mexico_City ya esta en enero", () => {
    const instant = new Date("2027-01-01T06:30:00Z");
    const purchases = [
        plan({ next: day(2026, 12, 31), monthly: 1_000 }),
        plan({ next: day(2027, 1, 15), monthly: 3_000 }),
    ];
    const mazatlan = summarize(purchases, todayIn(instant, "America/Mazatlan"));
    assert.equal(mazatlan.month, "2026-12");
    assert.equal(mazatlan.monthDueInCents, 1_000);
    const mexico = summarize(purchases, todayIn(instant, "America/Mexico_City"));
    assert.equal(mexico.month, "2027-01");
    assert.equal(mexico.monthDueInCents, 4_000);
    assert.equal(mexico.monthPlans, 2);
});

void test("N83 R14: una sola compra deja followingCharge en null y sin compras activas con fecha ambos son null", () => {
    const one = summarize([plan({ next: day(2026, 12, 20) })], day(2026, 12, 20));
    assert.ok(one.nextCharge);
    assert.equal(one.followingCharge, null);
    const none = summarize([plan({ next: null }), plan({ next: null, state: "SETTLED" })], day(2026, 12, 20));
    assert.equal(none.nextCharge, null);
    assert.equal(none.followingCharge, null);
});

void test("N83 R14: la misma fecha en dos tarjetas se desempata por alta y despues por id, sin depender del orden de entrada", () => {
    const older = plan({ accountId: AZUL, next: day(2026, 12, 20), at: 1 });
    const newer = plan({ accountId: VISA, next: day(2026, 12, 20), at: 2 });
    for (const input of [
        [older, newer],
        [newer, older],
    ]) {
        const summary = summarize(input, day(2026, 12, 1));
        assert.equal(summary.nextCharge?.purchaseId, older.id);
        assert.equal(summary.followingCharge?.purchaseId, newer.id);
    }
    const low = plan({ id: "00000000-0000-4000-8000-0000000000aa", next: day(2026, 12, 20), at: 5 });
    const high = plan({ id: "00000000-0000-4000-8000-0000000000bb", next: day(2026, 12, 20), at: 5 });
    assert.equal(summarize([high, low], day(2026, 12, 1)).nextCharge?.purchaseId, low.id);
});

void test("N83 R15: un adelanto y un pago suman uno cada uno y total menos cubiertas es la suma de las restantes", () => {
    const paid = plan({ next: day(2026, 12, 20), total: 6, paid: 1 });
    const advanced = plan({ next: day(2026, 12, 21), total: 4, advanced: 1 });
    const summary = summarize([paid, advanced], day(2026, 12, 1));
    assert.equal(summary.coveredInstallments, 2);
    assert.equal(summary.totalInstallments, 10);
    assert.equal(
        summary.totalInstallments - summary.coveredInstallments,
        paid.remainingInstallments + advanced.remainingInstallments,
    );
});

void test("N83 R11: sin compras todo es cero, month es el del dia dado y los conteos vienen en cero", () => {
    assert.deepEqual(summarize([], day(2027, 2, 3)), {
        totalDebtInCents: 0,
        activePlans: 0,
        activeCards: 0,
        month: "2027-02",
        monthDueInCents: 0,
        monthPlans: 0,
        nextCharge: null,
        followingCharge: null,
        coveredInstallments: 0,
        totalInstallments: 0,
        counts: {
            active: { purchases: 0, cards: 0 },
            finished: { purchases: 0, cards: 0 },
            all: { purchases: 0, cards: 0 },
        },
    });
});
