import { test } from "node:test";
import assert from "node:assert/strict";
import { PurchaseCycle } from "../src/domain/enums.js";
import type { Body } from "./support/entities-support.js";
import { withPostingDateWorld, type PostingDateWorld } from "./support/posting-date-http.js";
import { seedDebit } from "./support/card-payment-support.js";

const CLOSED = "CLOSED_STATEMENT_CHANGED";
const PAID = "PAID_STATEMENT_CHANGED";

async function cutoff(w: PostingDateWorld, accountId: string): Promise<Body> {
    const rows = (await w.app.call("GET", "/api/v1/cuentas/cortes", w.ana)).body as unknown as Body[];
    return rows.find((row) => row.accountId === accountId) ?? assert.fail("cutoff row missing");
}

const statement = (row: Body) => [
    row.statementBalanceInCents,
    row.statementPaidInCents,
    row.payableInCents,
    row.unbilledInCents,
];

async function pay(w: PostingDateWorld, accountId: string, amountInCents: number): Promise<void> {
    const debit = await seedDebit(w.app.repos, w.ana.user.id, 500_000);
    const reply = await w.app.call("POST", `/api/v1/cuentas/${accountId}/pagos`, w.ana, {
        sourceAccountId: debit.id,
        amountInCents,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
}

// Alta el 15 nov: cargos el 15 nov, 18 nov y 18 dic; el corte cerrado hoy (25 dic) es el 18 dic.
async function threeCharges(w: PostingDateWorld) {
    const card = await w.cycleCard();
    const purchase = await w.at("2026-11-15", () => w.purchase(card.id));
    const id = String(purchase.id);
    await w.at("2026-11-18", () => w.chargeNext(id));
    await w.at("2026-12-18", () => w.chargeNext(id));
    return { card, id };
}

void test("R11, R12: con el estado cubierto el cargo deshecho deja el pago como saldo a favor y avisa", async () => {
    await withPostingDateWorld(async (w) => {
        const { card, id } = await threeCharges(w);
        await pay(w, card.id, 3_000);
        const body = await w.changed(id, "2026-12-14");
        assert.deepEqual(body.warnings, [CLOSED, PAID]);
        assert.equal(body.balanceInFavorInCents, 1_000);
        assert.deepEqual(await w.money(card.id), [-1_000, 4_000]);
        assert.deepEqual(statement(await cutoff(w, card.id)), [1_000, 1_000, 0, 0]);
    });
});

void test("R11: sin pagos las nuevas fechas rigen ciclos, por pagar y sin facturar; los pagos no cambian", async () => {
    await withPostingDateWorld(async (w) => {
        const { card, id } = await threeCharges(w);
        await pay(w, card.id, 500);
        assert.deepEqual(statement(await cutoff(w, card.id)), [2_000, 500, 1_500, 1_000]);
        const body = await w.changed(id, "2026-11-18");
        assert.deepEqual(body.warnings, [CLOSED]);
        assert.equal(body.balanceInFavorInCents, 0);
        assert.deepEqual(statement(await cutoff(w, card.id)), [1_000, 500, 500, 1_000]);
        const cycle = await w.app.call("GET", `/api/v1/cuentas/${card.id}/ciclos?cutOffDate=2027-01-18`, w.ana);
        assert.deepEqual((cycle.body.data as Body[]).map((movement) => movement.description).sort(), [
            "Cargo de mensualidad 2/6: Laptop",
            "Pago de tarjeta: Tarjeta",
        ]);
        const payments = await w.app.call("GET", `/api/v1/cuentas/${card.id}/pagos`, w.ana);
        assert.equal((payments.body.data as Body[]).length, 1);
    });
});

void test("R17: un cargo que entra en un corte cubierto queda pendiente y avisa sin cambiar la fecha de compra", async () => {
    await withPostingDateWorld(async (w) => {
        const card = await w.cycleCard();
        const purchase = await w.purchase(card.id);
        const other = await w.app.call("POST", `/api/v1/cuentas/${card.id}/movimientos`, w.ana, {
            type: "EXPENSE",
            amountInCents: 700,
            category: "ENTERTAINMENT",
            description: "Compra",
            date: "2026-12-10T18:00:00.000Z",
        });
        assert.equal(other.status, 201);
        await pay(w, card.id, 1_700);
        assert.deepEqual(statement(await cutoff(w, card.id)), [700, 700, 0, 0]);

        const body = await w.changed(String(purchase.id), "2026-12-10");
        assert.deepEqual(body.warnings, [CLOSED, PAID]);
        assert.equal((body.purchase as Body).startDate, purchase.startDate);
        assert.deepEqual(statement(await cutoff(w, card.id)), [1_700, 1_700, 0, 1_000]);
    });
});

void test("R12: un cambio dentro del mismo ciclo no avisa", async () => {
    await withPostingDateWorld(async (w) => {
        const card = await w.cycleCard();
        const purchase = await w.purchase(card.id);
        assert.deepEqual((await w.changed(String(purchase.id), "2026-12-20")).warnings, []);
    });
});

void test("R13: la simulacion coincide con la escritura y no deja rastro", async () => {
    await withPostingDateWorld(async (w) => {
        const { card, id } = await threeCharges(w);
        await pay(w, card.id, 3_000);
        const snapshot = async () => ({
            charges: (await w.charges(card.id)).map((movement) => [movement.id, movement.date.toISOString()]),
            money: await w.money(card.id),
            events: (await w.events()).length,
            purchase: (await w.get(w.ana, id)).body,
        });
        const before = await snapshot();
        const simulated = await w.preview(w.ana, id, { postedDate: "2026-12-14" });
        assert.equal(simulated.status, 200, JSON.stringify(simulated.body));
        assert.deepEqual(await snapshot(), before);
        assert.deepEqual(simulated.body, await w.changed(id, "2026-12-14"));
    });
});

void test("R18: la simulacion del alta avisa y coincide con el alta", async () => {
    await withPostingDateWorld(async (w) => {
        const card = await w.cycleCard();
        const events = (await w.events()).length;
        const simulated = await w.previewNew(w.ana, card.id, { postedDate: "2026-12-10" });
        assert.equal(simulated.status, 200, JSON.stringify(simulated.body));
        assert.deepEqual(simulated.body, {
            paidInstallments: 2,
            status: "ACTIVE",
            nextChargeDate: "2027-01-18",
            changes: {
                moved: [],
                removed: [],
                created: [
                    { installmentNumber: 1, amountInCents: 1_000, date: "2026-12-10" },
                    { installmentNumber: 2, amountInCents: 1_000, date: "2026-12-18" },
                ],
            },
            warnings: [CLOSED],
            balanceInFavorInCents: 0,
        });
        assert.equal((await w.events()).length, events);
        assert.deepEqual(await w.money(card.id), [0, 0]);
        assert.equal((await w.list(w.ana, card.id)).body.total, 0);

        const created = await w.purchase(card.id, { postedDate: "2026-12-10" });
        assert.equal(created.paidInstallments, 2);
        assert.equal(created.nextChargeDate, "2027-01-18");
        assert.equal(created.postedDate, "2026-12-10");
        assert.deepEqual((await w.previewNew(w.ana, card.id)).body.warnings, []);
    });
});

void test("R18: la simulacion del alta avisa tambien del estado pagado", async () => {
    await withPostingDateWorld(async (w) => {
        const card = await w.cycleCard(w.ana, PurchaseCycle.NEXT);
        const spent = await w.app.call("POST", `/api/v1/cuentas/${card.id}/movimientos`, w.ana, {
            type: "EXPENSE",
            amountInCents: 700,
            category: "ENTERTAINMENT",
            description: "Compra",
            date: "2026-12-10T18:00:00.000Z",
        });
        assert.equal(spent.status, 201);
        await pay(w, card.id, 700);
        const simulated = await w.previewNew(w.ana, card.id, { postedDate: "2026-12-10" });
        assert.deepEqual(simulated.body.warnings, [CLOSED, PAID]);
    });
});
