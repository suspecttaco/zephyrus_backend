import { test } from "node:test";
import assert from "node:assert/strict";
import { rows } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp } from "./support/entities-support.js";
import { withInstallmentWorld } from "./support/installment-http.js";

const summaryPath = (id: string) => `/api/v1/cuentas/${id}/resumen`;

const summaryOf = async (app: EntitiesApp, who: Actor, accountId: string): Promise<Body> => {
    const reply = await app.call("GET", summaryPath(accountId), who);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body;
};

const income = (app: EntitiesApp, who: Actor, accountId: string, amountInCents: number) =>
    app.call("POST", `/api/v1/accounts/${accountId}/movements`, who, {
        type: "INCOME",
        amountInCents,
        description: "abono",
    });

const totals = (summary: Body) => [summary.balanceInCents, summary.installmentDebtInCents, summary.totalDebtInCents];

async function personalReport(app: EntitiesApp, who: Actor): Promise<Body> {
    const group = await app.seedGroup(who.user);
    const reply = await app.call("GET", `/api/v1/reportes/balance?grupo=${group.id}`, who);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return (reply.body.data as Body).personal as Body;
}

void test("R4: la deuda total no cambia al pagar ni adelantar; un abono la baja exactamente su monto", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const purchase = String((await world.purchase(card.id, { totalAmountInCents: 6_000 })).id);
        assert.deepEqual(totals(await summaryOf(app, world.ana, card.id)), [0, 6_000, 6_000]);

        assert.equal((await world.pay(world.ana, purchase)).status, 200);
        assert.deepEqual(totals(await summaryOf(app, world.ana, card.id)), [1_000, 5_000, 6_000]);

        assert.equal((await world.advance(world.ana, purchase, { count: 2 })).status, 200);
        assert.deepEqual(totals(await summaryOf(app, world.ana, card.id)), [3_000, 3_000, 6_000]);

        assert.equal((await income(app, world.ana, card.id, 1_500)).status, 201);
        assert.deepEqual(totals(await summaryOf(app, world.ana, card.id)), [1_500, 3_000, 4_500]);
    });
});

void test("R4: liquidar deja la deuda a plazos en 0 y cancelar deja la deuda como si la compra no hubiera existido", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const settled = String((await world.purchase(card.id, { totalInstallments: 2, totalAmountInCents: 2_000 })).id);
        const doomed = String((await world.purchase(card.id, { totalInstallments: 4, totalAmountInCents: 4_000 })).id);
        assert.deepEqual(totals(await summaryOf(app, world.ana, card.id)), [0, 6_000, 6_000]);
        await world.pay(world.ana, doomed);
        await world.advance(world.ana, doomed, { count: 1 });
        await world.advance(world.ana, settled, { count: 2 });
        const mid = await summaryOf(app, world.ana, card.id);
        assert.deepEqual(totals(mid), [4_000, 2_000, 6_000]);
        assert.deepEqual(
            (mid.pendingInstallments as Body[]).map((row) => row.purchaseId),
            [doomed],
        );

        assert.equal((await world.cancel(world.ana, doomed)).status, 200);
        const after = await summaryOf(app, world.ana, card.id);
        assert.deepEqual(totals(after), [2_000, 0, 2_000]);
        assert.deepEqual(after.pendingInstallments, []);
        assert.equal(after.nextInstallmentsTotalInCents, 0);
    });
});

void test("R5: dos tarjetas del usuario y una ajena cuentan solo lo suyo y coinciden con /compras-plazos", async () => {
    await withInstallmentWorld(async (world, app) => {
        const first = await world.card();
        const second = await world.card();
        const foreign = await world.card(world.beto);
        const firstPurchase = String((await world.purchase(first.id)).id);
        const secondPurchase = String(
            (await world.purchase(second.id, { totalInstallments: 3, totalAmountInCents: 3_000 })).id,
        );
        await world.purchase(foreign.id, { totalInstallments: 2, totalAmountInCents: 2_000 }, world.beto);
        await world.pay(world.ana, firstPurchase);

        for (const card of [first, second]) {
            const summary = await summaryOf(app, world.ana, card.id);
            const listed = rows((await world.list(world.ana, card.id, "activa=true")).body);
            assert.deepEqual(
                (summary.pendingInstallments as Body[]).map((row) => row.purchaseId),
                listed.map((row) => row.id).reverse(),
            );
            for (const row of summary.pendingInstallments as Body[]) {
                const detail = (await world.get(world.ana, String(row.purchaseId))).body;
                assert.equal(row.remainingDebtInCents, detail.remainingDebtInCents);
                assert.equal(row.remainingInstallments, detail.remainingInstallments);
            }
        }
        assert.deepEqual(totals(await summaryOf(app, world.ana, first.id)), [1_000, 5_000, 6_000]);
        assert.deepEqual(totals(await summaryOf(app, world.ana, second.id)), [0, 3_000, 3_000]);
        assert.deepEqual(totals(await summaryOf(app, world.beto, foreign.id)), [0, 2_000, 2_000]);

        await world.advance(world.ana, secondPurchase, { count: 3 });
        await world.cancel(world.ana, firstPurchase);
        assert.deepEqual(totals(await summaryOf(app, world.ana, second.id)), [3_000, 0, 3_000]);
        assert.deepEqual(totals(await summaryOf(app, world.ana, first.id)), [0, 0, 0]);
        assert.deepEqual(totals(await summaryOf(app, world.beto, foreign.id)), [0, 2_000, 2_000]);
    });
});

void test("R4: con una o varias tarjetas el reporte de balance coincide con los resumenes", async () => {
    await withInstallmentWorld(async (world, app) => {
        const first = await world.card();
        const firstPurchase = String((await world.purchase(first.id)).id);
        await world.pay(world.ana, firstPurchase);
        let report = await personalReport(app, world.ana);
        const summary = await summaryOf(app, world.ana, first.id);
        assert.equal(report.installmentDebtInCents, summary.installmentDebtInCents);
        assert.equal(report.creditUsedInCents, summary.balanceInCents);

        const second = await world.card();
        await world.purchase(second.id, { totalInstallments: 3, totalAmountInCents: 3_000 });
        report = await personalReport(app, world.ana);
        const a = await summaryOf(app, world.ana, first.id);
        const b = await summaryOf(app, world.ana, second.id);
        assert.equal(
            report.installmentDebtInCents,
            Number(a.installmentDebtInCents) + Number(b.installmentDebtInCents),
        );
        assert.equal(report.creditUsedInCents, Number(a.balanceInCents) + Number(b.balanceInCents));
    });
});
