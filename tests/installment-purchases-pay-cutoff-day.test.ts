import { test } from "node:test";
import assert from "node:assert/strict";
import { PurchaseCycle } from "../src/domain/enums.js";
import type { Body, Reply } from "./support/entities-support.js";
import { withCutoffHttp } from "./support/cutoff-day-http.js";
import type { CutoffHttpWorld } from "./support/cutoff-day-http.js";
import { seedDebt } from "./support/own-vs-owed-world.js";
import { CUTOFF_NOON, MAZATLAN, MEXICO } from "./support/cutoff-day-world.js";

type Row = Record<string, unknown>;

const CYCLE_DATES = ["2026-12-18", "2027-01-18", "2027-02-18"];
const CLOSING = "an installment of this purchase was already charged for the cycle that closes today";
const CYCLE = "the installment of the current cycle is already charged";

const detailOf = (reply: Reply): Row[] => (reply.body.error as Body).details as Row[];

function assertConflict(reply: Reply, message?: string): void {
    assert.equal(reply.status, 409, JSON.stringify(reply.body));
    const error = reply.body.error as Body;
    assert.equal(error.code, "conflict");
    assert.equal(error.message, "The request conflicts with the current state of the resource.");
    if (message === undefined) assert.equal(error.details, undefined);
    else assert.deepEqual(detailOf(reply), [{ field: "installmentPurchase", message }]);
}

const totals = (snapshot: Awaited<ReturnType<CutoffHttpWorld["snapshot"]>>, date: string): Row =>
    snapshot.cycles[date].totals as Row;

void test("R1 R7: compra del 18 dic con NEXT se paga el mismo dia: 200, calendario al 18 feb y segundo clic 409 con motivo", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        const { ana } = world;
        const card = await world.card(ana);
        const purchase = await world.purchase(ana, card.id);
        assert.equal(purchase.nextChargeDate, "2027-01-18");

        const reply = await world.pay(ana, String(purchase.id));
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.equal(reply.headers.get("cache-control"), "no-store");
        const paid = reply.body.purchase as Body;
        assert.deepEqual(
            [paid.paidInstallments, paid.advancedInstallments, paid.remainingInstallments, paid.nextChargeDate],
            [1, 0, 5, "2027-02-18"],
        );
        const movement = reply.body.movement as Body;
        assert.deepEqual(
            [movement.type, movement.amountInCents, movement.description],
            ["EXPENSE", 1_000, "Pago de mensualidad: Laptop"],
        );
        const account = (await world.app.call("GET", `/api/v1/accounts/${card.id}`, ana)).body;
        assert.deepEqual([account.balanceInCents, account.installmentReservedInCents], [1_000, 5_000]);

        assertConflict(await world.pay(ana, String(purchase.id)), CLOSING);
        const unchanged = (await world.get(ana, String(purchase.id))).body;
        assert.deepEqual(unchanged, paid);
        const rows = (await world.app.call("GET", `/api/v1/accounts/${card.id}/movements?limit=100`, ana)).body;
        assert.equal((rows.data as Row[]).length, 1);
    });
});

void test("R1 R8: el pago de tarjeta ya ve deuda cargada despues de pagar la mensualidad el dia del corte", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        const { ana, app } = world;
        const card = await world.card(ana);
        const debit = (await import("./support/card-payment-support.js")).seedDebit;
        const source = await debit(app.repos, ana.user.id, 100_000);
        const purchase = await world.purchase(ana, card.id);
        const before = await app.call("POST", `/api/v1/cuentas/${card.id}/pagos`, ana, {
            sourceAccountId: source.id,
            amountInCents: 1_000,
        });
        assert.equal(before.status, 409);
        assert.equal((await world.pay(ana, String(purchase.id))).status, 200);
        const after = await app.call("POST", `/api/v1/cuentas/${card.id}/pagos`, ana, {
            sourceAccountId: source.id,
            amountInCents: 1_000,
        });
        assert.equal(after.status, 201, JSON.stringify(after.body));
        assert.equal((after.body.card as Body).balanceInCents, 0);
    });
});

for (const withDebt of [false, true]) {
    void test(`R8: las cifras de cuenta no cambian y la mensualidad pasa del ciclo 18 ene al 18 dic sin doble conteo (${withDebt ? "con" : "sin"} deuda personal)`, async () => {
        await withCutoffHttp(CUTOFF_NOON, async (world) => {
            const { ana, app } = world;
            const card = await world.card(ana);
            const purchase = await world.purchase(ana, card.id);
            if (withDebt) {
                await seedDebt(app.repos, {
                    creditorUserId: ana.user.id,
                    accountId: card.id,
                    amountInCents: 3_000,
                    purchase: { id: String(purchase.id), count: 6, charged: 0 },
                });
            }
            const before = await world.snapshot(ana, card.id, CYCLE_DATES);
            assert.equal(before.summary.totalDebtInCents, 6_000);
            assert.deepEqual([before.summary.balanceInCents, before.summary.installmentDebtInCents], [0, 6_000]);
            assert.deepEqual(
                CYCLE_DATES.map((date) => (before.cycles[date].cycle as Row).status),
                ["CLOSED", "CURRENT", "FUTURE"],
            );

            assert.equal((await world.pay(ana, String(purchase.id))).status, 200);
            const after = await world.snapshot(ana, card.id, CYCLE_DATES);

            assert.deepEqual([after.summary.balanceInCents, after.summary.installmentDebtInCents], [1_000, 5_000]);
            for (const key of ["totalDebtInCents", "owedToMeInCents", "ownShareInCents"]) {
                assert.equal(after.summary[key], before.summary[key], key);
            }
            assert.equal(after.summary.totalDebtInCents, 6_000);
            if (withDebt)
                assert.deepEqual([after.summary.owedToMeInCents, after.summary.ownShareInCents], [3_000, 3_000]);

            const [closedBefore, currentBefore] = [totals(before, "2026-12-18"), totals(before, "2027-01-18")];
            const [closedAfter, currentAfter] = [totals(after, "2026-12-18"), totals(after, "2027-01-18")];
            assert.equal((closedAfter.chargesInCents as number) - (closedBefore.chargesInCents as number), 1_000);
            assert.equal((closedAfter.cycleTotalInCents as number) - (closedBefore.cycleTotalInCents as number), 1_000);
            assert.equal((currentBefore.projectedInCents as number) - (currentAfter.projectedInCents as number), 1_000);
            assert.equal(closedAfter.ownShareInCents, null);
            assert.deepEqual([closedBefore.chargesInCents, currentBefore.projectedInCents], [0, 1_000]);
            assert.deepEqual([closedAfter.chargesInCents, currentAfter.projectedInCents], [1_000, 0]);
            const keys = ["chargesInCents", "projectedInCents"] as const;
            const sum = (snapshot: typeof before) =>
                CYCLE_DATES.reduce(
                    (acc, date) =>
                        acc + keys.reduce((inner, key) => inner + (totals(snapshot, date)[key] as number), 0),
                    0,
                );
            assert.equal(sum(after), sum(before));
            assert.deepEqual(totals(after, "2027-02-18"), totals(before, "2027-02-18"));
            if (withDebt) {
                const owed = (snapshot: typeof before, date: string) => [
                    totals(snapshot, date).owedFromChargesInCents,
                    totals(snapshot, date).owedFromProjectedInCents,
                ];
                const moved = (3_000 / 6_000) * 1_000;
                assert.deepEqual(owed(before, "2026-12-18"), [0, 0]);
                assert.deepEqual(owed(after, "2026-12-18"), [moved, 0]);
                assert.deepEqual(owed(before, "2027-01-18"), [0, moved]);
                assert.deepEqual(owed(after, "2027-01-18"), [0, 0]);
            }

            const cardBefore = ((before.board.owes as Row).cards as Row[])[0];
            const cardAfter = ((after.board.owes as Row).cards as Row[])[0];
            for (const key of ["totalDebtInCents", "owedToMeInCents", "ownShareInCents"]) {
                assert.equal(cardAfter[key], cardBefore[key], `tablero ${key}`);
            }
            assert.equal(cardAfter.usedCreditInCents, 1_000);
        });
    });
}

void test("R2: ventana de pago del 18 dic al 18 ene con la compra del 18 dic y NEXT", async () => {
    for (const iso of [
        "2026-12-19T18:00:00Z",
        "2026-12-31T18:00:00Z",
        "2027-01-17T18:00:00Z",
        "2027-01-18T18:00:00Z",
    ]) {
        await withCutoffHttp(CUTOFF_NOON, async (world) => {
            const card = await world.card(world.ana);
            const purchase = await world.purchase(world.ana, card.id);
            world.setClock(iso);
            const reply = await world.pay(world.ana, String(purchase.id));
            assert.equal(reply.status, 200, iso);
            assert.equal((reply.body.purchase as Body).nextChargeDate, "2027-02-18");
            assertConflict(
                await world.pay(world.ana, String(purchase.id)),
                iso.startsWith("2027-01-18") ? CLOSING : CYCLE,
            );
        });
    }
});

void test("R3: compra del 17 dic: pagar el 18, segundo clic 409 de cierre, el 19 dic de nuevo 200", async () => {
    await withCutoffHttp("2026-12-17T18:00:00Z", async (world) => {
        const card = await world.card(world.ana);
        const purchase = await world.purchase(world.ana, card.id);
        assert.equal(purchase.nextChargeDate, "2026-12-18");
        world.setClock(CUTOFF_NOON);
        assert.equal((await world.pay(world.ana, String(purchase.id))).status, 200);
        assertConflict(await world.pay(world.ana, String(purchase.id)), CLOSING);
        world.setClock("2026-12-19T18:00:00Z");
        const next = await world.pay(world.ana, String(purchase.id));
        assert.equal(next.status, 200);
        assert.equal((next.body.purchase as Body).paidInstallments, 2);
    });
});

void test("R5: CLOSING y corte 13 se comportan como antes", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        const closing = await world.card(world.ana, { cycle: PurchaseCycle.CLOSING });
        const first = await world.purchase(world.ana, closing.id);
        assert.equal(first.nextChargeDate, "2026-12-18");
        assert.equal((await world.pay(world.ana, String(first.id))).status, 200);
        assertConflict(await world.pay(world.ana, String(first.id)), CLOSING);

        const other = await world.card(world.ana, { cutOffDay: 13 });
        const second = await world.purchase(world.ana, other.id);
        assert.equal(second.nextChargeDate, "2027-01-13");
        assert.equal((await world.pay(world.ana, String(second.id))).status, 200);
        assertConflict(await world.pay(world.ana, String(second.id)), CYCLE);
    });
});

void test("R7: la compra cancelada o liquidada responde 409 sin details", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        const card = await world.card(world.ana);
        const single = await world.purchase(world.ana, card.id, { totalAmountInCents: 1_000, totalInstallments: 1 });
        assert.equal((await world.pay(world.ana, String(single.id))).status, 200);
        assertConflict(await world.pay(world.ana, String(single.id)));

        const cancelled = await world.purchase(world.ana, card.id);
        const cancel = await world.app.call(
            "POST",
            `/api/v1/compras-plazos/${String(cancelled.id)}/cancelar`,
            world.ana,
        );
        assert.equal(cancel.status, 200);
        assertConflict(await world.pay(world.ana, String(cancelled.id)));
    });
});

void test("R10: sin token 401, compra ajena e inexistente 404 uniforme (tambien administrador), lector 403 y ningun fallo escribe", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        const card = await world.card(world.ana);
        const purchase = await world.purchase(world.ana, card.id);
        const id = String(purchase.id);
        const before = (await world.get(world.ana, id)).body;
        assert.equal((await world.pay(undefined, id)).status, 401);
        for (const who of [world.beto, world.admin]) {
            const reply = await world.pay(who, id);
            assert.equal(reply.status, 404);
            assert.equal((reply.body.error as Body).details, undefined);
        }
        const missing = await world.pay(world.ana, "00000000-0000-4000-8000-000000000000");
        const malformed = await world.pay(world.ana, "no-es-un-id");
        assert.equal(missing.status, 404);
        assert.equal(malformed.status, 404);
        assert.deepEqual(missing.body, (await world.pay(world.beto, id)).body);
        assert.equal((await world.pay(world.lector, id)).status, 403);
        assert.deepEqual((await world.get(world.ana, id)).body, before);
        const account = (await world.app.call("GET", `/api/v1/accounts/${card.id}`, world.ana)).body;
        assert.equal(account.balanceInCents, 0);
    });
});

void test("R13: en Mazatlan y Mexico_City el dia del corte empieza a la medianoche de cada zona", async () => {
    const cases: [string, string, string][] = [
        [MEXICO, "2026-12-18T05:59:00Z", "2026-12-18T06:00:00Z"],
        [MAZATLAN, "2026-12-18T06:59:00Z", "2026-12-18T07:00:00Z"],
    ];
    for (const [zone, before, after] of cases) {
        await withCutoffHttp(after, async (world) => {
            await world.setZone(world.ana, zone);
            const card = await world.card(world.ana);
            const purchase = await world.purchase(world.ana, card.id);
            assert.equal(purchase.nextChargeDate, "2027-01-18", zone);
            world.setClock(before);
            assertConflict(await world.pay(world.ana, String(purchase.id)), CYCLE);
            world.setClock(after);
            assert.equal((await world.pay(world.ana, String(purchase.id))).status, 200, zone);
        });
    }
});

void test("R13: el mismo instante 06:30Z es 200 en Mexico_City y 409 de ciclo en Mazatlan", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        await world.setZone(world.beto, MAZATLAN);
        const mexico = await world.purchase(world.ana, (await world.card(world.ana)).id);
        const mazatlan = await world.purchase(world.beto, (await world.card(world.beto)).id);
        world.setClock("2026-12-18T06:30:00Z");
        assert.equal((await world.pay(world.ana, String(mexico.id))).status, 200);
        assertConflict(await world.pay(world.beto, String(mazatlan.id)), CYCLE);
    });
});
