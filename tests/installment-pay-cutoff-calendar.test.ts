import { test } from "node:test";
import assert from "node:assert/strict";
import type { Body } from "./support/entities-support.js";
import { withCutoffHttp } from "./support/cutoff-day-http.js";
import { seedDebt } from "./support/own-vs-owed-world.js";
import { CUTOFF_NOON, MAZATLAN, MEXICO } from "./support/cutoff-day-world.js";

const paidOf = (body: Body): Body => body.purchase as Body;

const CASES: [number, number, string, string, string, string][] = [
    [12, 31, "2027-01-31T18:00:00Z", "2027-02-28", "2027-03-31", "corte 31, compra 31 ene 2027"],
    [13, 31, "2027-02-28T18:00:00Z", "2027-03-31", "2027-04-30", "corte 31, compra 28 feb 2027"],
    [14, 31, "2028-02-29T18:00:00Z", "2028-03-31", "2028-04-30", "corte 31, compra 29 feb 2028 (bisiesto)"],
    [15, 30, "2027-02-28T18:00:00Z", "2027-03-30", "2027-04-30", "corte 30, compra 28 feb 2027"],
    [16, 31, "2026-12-31T18:00:00Z", "2027-01-31", "2027-02-28", "corte 31, compra 31 dic 2026 (cambio de ano)"],
];

for (const [row, cutOffDay, boughtAt, first, second, label] of CASES) {
    void test(`R9 fila ${String(row)}: ${label}: pagable el dia del corte y segundo clic 409 de cierre`, async () => {
        await withCutoffHttp(boughtAt, async (world) => {
            const card = await world.card(world.ana, { cutOffDay });
            const purchase = await world.purchase(world.ana, card.id);
            assert.equal(purchase.nextChargeDate, first);
            const reply = await world.pay(world.ana, String(purchase.id));
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
            assert.equal(paidOf(reply.body).nextChargeDate, second);
            const again = await world.pay(world.ana, String(purchase.id));
            assert.equal(again.status, 409);
            assert.equal(
                ((again.body.error as Body).details as Body[])[0].message,
                "an installment of this purchase was already charged for the cycle that closes today",
            );
        });
    });
}

void test("R9 fila 18: dos mensualidades de la compra del 18 dic: la 1 el dia del corte, 409 del 19 dic al 17 ene y de cierre el 18 ene, la 2 el 19 ene", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        const card = await world.card(world.ana);
        const purchase = await world.purchase(world.ana, card.id, { totalAmountInCents: 2_000, totalInstallments: 2 });
        const id = String(purchase.id);
        assert.equal((await world.pay(world.ana, id)).status, 200);
        for (const iso of ["2026-12-19T18:00:00Z", "2027-01-17T18:00:00Z", "2027-01-18T18:00:00Z"]) {
            world.setClock(iso);
            assert.equal((await world.pay(world.ana, id)).status, 409, iso);
        }
        world.setClock("2027-01-19T18:00:00Z");
        const last = await world.pay(world.ana, id);
        assert.equal(last.status, 200);
        assert.deepEqual(
            [paidOf(last.body).status, paidOf(last.body).paidInstallments, paidOf(last.body).nextChargeDate],
            ["SETTLED", 2, null],
        );
    });
});

void test("R9 fila 18: la ultima mensualidad con abono parcial se carga por la diferencia", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        const card = await world.card(world.ana);
        const purchase = await world.purchase(world.ana, card.id, { totalAmountInCents: 2_000, totalInstallments: 2 });
        const id = String(purchase.id);
        assert.equal((await world.advance(world.ana, id, { amountInCents: 400 })).status, 200);
        assert.equal((await world.pay(world.ana, id)).status, 200);
        world.setClock("2027-01-19T18:00:00Z");
        const last = await world.pay(world.ana, id);
        assert.equal(last.status, 200);
        assert.equal((last.body.movement as Body).amountInCents, 600);
        assert.equal(paidOf(last.body).status, "SETTLED");
    });
});

void test("R9 fila 19: compra del 18 nov con primer cargo el 18 dic cargado por el barrido: el pago del 18 dic es 409 de cierre y el 19 dic ya es pagable", async () => {
    await withCutoffHttp("2026-11-18T18:00:00Z", async (world) => {
        const card = await world.card(world.ana);
        const purchase = await world.purchase(world.ana, card.id, { totalAmountInCents: 2_000, totalInstallments: 2 });
        const id = String(purchase.id);
        assert.equal(purchase.nextChargeDate, "2026-12-18");
        world.setClock(CUTOFF_NOON);
        assert.deepEqual(await world.charge(id, 1, CUTOFF_NOON), { charged: 1 });
        const blocked = await world.pay(world.ana, id);
        assert.equal(blocked.status, 409);
        world.setClock("2026-12-19T18:00:00Z");
        const last = await world.pay(world.ana, id);
        assert.equal(last.status, 200);
        assert.equal(paidOf(last.body).status, "SETTLED");
    });
});

void test("R6: la deuda personal ligada marca la cuota 1 como cargada una sola vez al pagar el dia del corte", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        const card = await world.card(world.ana);
        const purchase = await world.purchase(world.ana, card.id);
        const debt = await seedDebt(world.app.repos, {
            creditorUserId: world.ana.user.id,
            accountId: card.id,
            amountInCents: 3_000,
            purchase: { id: String(purchase.id), count: 6, charged: 0 },
        });
        assert.equal((await world.pay(world.ana, String(purchase.id))).status, 200);
        assert.equal((await world.pay(world.ana, String(purchase.id))).status, 409);
        const stored = await world.app.repos.personalDebtRepository.findById(debt.id);
        assert.deepEqual([stored?.chargedInstallments, stored?.advancedInstallments], [1, 0]);
        assert.deepEqual(await world.charge(String(purchase.id), 1, "2027-01-18T18:00:00Z"), { charged: 0 });
        const again = await world.app.repos.personalDebtRepository.findById(debt.id);
        assert.equal(again?.chargedInstallments, 1);
    });
});

void test("R6: pagar el dia del corte con mensualidades adelantadas: advancedInstallments no cambia y las cifras cuadran", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        const card = await world.card(world.ana);
        const purchase = await world.purchase(world.ana, card.id);
        const id = String(purchase.id);
        assert.equal((await world.advance(world.ana, id, { count: 2 })).status, 200);
        const advanced = (await world.get(world.ana, id)).body;
        assert.deepEqual(
            [advanced.paidInstallments, advanced.advancedInstallments, advanced.remainingInstallments],
            [0, 2, 4],
        );
        assert.equal(advanced.nextChargeDate, "2027-01-18");
        const accountBefore = (await world.app.call("GET", `/api/v1/accounts/${card.id}`, world.ana)).body;

        const reply = await world.pay(world.ana, id);
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        const purchaseAfter = paidOf(reply.body);
        assert.deepEqual(
            [
                purchaseAfter.paidInstallments,
                purchaseAfter.advancedInstallments,
                purchaseAfter.remainingInstallments,
                purchaseAfter.nextChargeDate,
                purchaseAfter.remainingDebtInCents,
            ],
            [1, 2, 3, "2027-02-18", 3_000],
        );
        const accountAfter = (await world.app.call("GET", `/api/v1/accounts/${card.id}`, world.ana)).body;
        assert.equal(
            (accountAfter.balanceInCents as number) + (accountAfter.installmentReservedInCents as number),
            (accountBefore.balanceInCents as number) + (accountBefore.installmentReservedInCents as number),
        );
        assert.equal((accountAfter.balanceInCents as number) - (accountBefore.balanceInCents as number), 1_000);
        assert.equal(accountAfter.installmentReservedInCents, 3_000);
        assert.equal((await world.pay(world.ana, id)).status, 409);
    });
});

void test("R13 filas 27-28: el cierre de la ventana en cada zona: 23:59 del 18 ene y 00:00 del 19 ene siguen siendo 200", async () => {
    const edges: [string, string, string][] = [
        [MEXICO, "2027-01-19T05:59:00Z", "2027-01-19T06:00:00Z"],
        [MAZATLAN, "2027-01-19T06:59:00Z", "2027-01-19T07:00:00Z"],
    ];
    for (const [zone, lastMinute, nextDay] of edges) {
        for (const iso of [lastMinute, nextDay]) {
            await withCutoffHttp(CUTOFF_NOON, async (world) => {
                await world.setZone(world.ana, zone);
                const card = await world.card(world.ana);
                const purchase = await world.purchase(world.ana, card.id);
                world.setClock(iso);
                assert.equal((await world.pay(world.ana, String(purchase.id))).status, 200, `${zone} ${iso}`);
            });
        }
    }
});

void test("R13 fila 30: pago a las 23:30 locales del 18 dic en Mazatlan cuenta al ciclo 18 dic y el mismo instante en Mexico_City al ciclo 18 ene", async () => {
    const instant = "2026-12-19T06:30:00Z";
    for (const [zone, cycleDate, other] of [
        [MAZATLAN, "2026-12-18", "2027-01-18"],
        [MEXICO, "2027-01-18", "2026-12-18"],
    ] as const) {
        await withCutoffHttp(CUTOFF_NOON, async (world) => {
            await world.setZone(world.ana, zone);
            const card = await world.card(world.ana);
            const purchase = await world.purchase(world.ana, card.id);
            world.setClock(instant);
            assert.equal((await world.pay(world.ana, String(purchase.id))).status, 200, zone);
            const charged = async (date: string) => {
                const body = (await world.snapshot(world.ana, card.id, [date])).cycles[date];
                return (body.totals as Body).chargesInCents;
            };
            assert.equal(await charged(cycleDate), 1_000, `${zone} ${cycleDate}`);
            assert.equal(await charged(other), 0, `${zone} ${other}`);
        });
    }
});
