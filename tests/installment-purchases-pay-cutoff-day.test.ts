import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, PurchaseCycle } from "../src/domain/enums.js";
import type { Body } from "./support/entities-support.js";
import { BOARD, withCutoffHttp } from "./support/cutoff-day-http.js";
import type { CutoffHttpWorld } from "./support/cutoff-day-http.js";
import { CUTOFF_NOON, MAZATLAN } from "./support/cutoff-day-world.js";
import { accountPath, read } from "./support/own-vs-owed-world.js";

type Row = Record<string, unknown>;

const CYCLE = "the installment of the current cycle is already charged";

const movements = async (world: CutoffHttpWorld, accountId: string): Promise<Row[]> =>
    (await read(world.app, world.ana, `/api/v1/accounts/${accountId}/movements?limit=100`)).data as Row[];

const cycle = (world: CutoffHttpWorld, accountId: string, date: string): Promise<Body> =>
    read(world.app, world.ana, `${accountPath(accountId, "ciclos")}?cutOffDate=${date}`);

const cutOffRow = async (world: CutoffHttpWorld, accountId: string): Promise<Row> => {
    const reply = await world.app.call("GET", "/api/v1/cuentas/cortes", world.ana);
    const rows = reply.body as unknown as Row[];
    const row = rows.find((item) => item.accountId === accountId);
    assert.ok(row);
    return row;
};

void test("R3: el 201 del alta trae la primera mensualidad cargada y su movimiento", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        const card = await world.card(world.ana);
        const purchase = await world.purchase(world.ana, card.id);
        assert.deepEqual(
            [purchase.paidInstallments, purchase.remainingInstallments, purchase.nextChargeDate],
            [1, 5, "2027-01-18"],
        );
        const [movement] = await movements(world, card.id);
        assert.deepEqual(
            [movement.type, movement.amountInCents, movement.description],
            ["EXPENSE", 1_000, "Cargo de mensualidad 1/6: Laptop"],
        );
        const account = await read(world.app, world.ana, `/api/v1/accounts/${card.id}`);
        assert.deepEqual([account.balanceInCents, account.installmentReservedInCents], [1_000, 5_000]);
    });
});

void test("R16: POST pagar responde 409 sin escribir, sin details si ya no esta activa y 404 si no es propia", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        const card = await world.card(world.ana);
        const purchase = await world.purchase(world.ana, card.id);
        const id = String(purchase.id);
        const reply = await world.pay(world.ana, id);
        assert.equal(reply.status, 409);
        assert.deepEqual((reply.body.error as Body).details, [{ field: "installmentPurchase", message: CYCLE }]);
        assert.deepEqual((await world.get(world.ana, id)).body, purchase);
        assert.equal((await movements(world, card.id)).length, 1);

        for (const who of [world.beto, world.admin]) assert.equal((await world.pay(who, id)).status, 404);
        for (const other of [randomUUID(), "no-es-uuid"]) {
            assert.equal((await world.pay(world.ana, other)).status, 404, other);
        }
        assert.equal((await world.pay(undefined, id)).status, 401);

        await world.app.call("POST", `/api/v1/compras-plazos/${id}/cancelar`, world.ana);
        const cancelled = await world.pay(world.ana, id);
        assert.equal(cancelled.status, 409);
        assert.equal((cancelled.body.error as Body).details, undefined);
    });
});

void test("R2 R12 R13: el cargo cuenta en el ciclo que abre, no en el estado cerrado, y la proyeccion fecha las aperturas", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        const card = await world.card(world.ana);
        await world.purchase(world.ana, card.id);

        const open = await cycle(world, card.id, "2027-01-18");
        assert.equal((open.totals as Row).chargesInCents, 1_000);
        assert.equal((open.totals as Row).projectedInCents, 0);
        assert.equal(((await cycle(world, card.id, "2026-12-18")).totals as Row).chargesInCents, 0);
        const next = await cycle(world, card.id, "2027-02-18");
        assert.deepEqual(
            (next.projected as Row[]).map((item) => [item.date, item.installmentNumber]),
            [["2027-01-18", 2]],
        );

        const row = await cutOffRow(world, card.id);
        assert.deepEqual(
            [row.payableInCents, row.unbilledInCents, row.installmentsDueAtCutOffInCents],
            [0, 1_000, 1_000],
        );
        const summary = await read(world.app, world.ana, accountPath(card.id, "resumen"));
        assert.equal(summary.nextInstallmentsTotalInCents, 1_000);
        const board = await read(world.app, world.ana, `${BOARD}?upcomingDays=65`);
        const upcoming = (board.upcoming as Body).items as Row[];
        assert.deepEqual(
            upcoming
                .filter((item) => item.kind === "INSTALLMENT")
                .map((item) => [item.dueDate, item.installmentNumber]),
            [
                ["2027-01-18", 2],
                ["2027-02-18", 3],
            ],
        );
    });
});

void test("R1 R2: la compra del 17 carga el 18 la segunda mensualidad en el ciclo nuevo, tambien tras cambiar de zona", async () => {
    await withCutoffHttp("2026-12-17T18:00:00Z", async (world) => {
        const card = await world.card(world.ana);
        const purchase = await world.purchase(world.ana, card.id);
        assert.equal(purchase.nextChargeDate, "2026-12-18");
        assert.deepEqual(await world.charge(String(purchase.id), 2, "2026-12-17T23:00:00Z"), { charged: 0 });
        world.setClock(CUTOFF_NOON);
        assert.deepEqual(await world.charge(String(purchase.id), 2, CUTOFF_NOON), { charged: 1 });
        for (const zone of [null, MAZATLAN, "America/New_York"]) {
            if (zone !== null) await world.setZone(world.ana, zone);
            const row = await cutOffRow(world, card.id);
            assert.deepEqual([row.payableInCents, row.unbilledInCents], [1_000, 1_000], String(zone));
            assert.equal(((await cycle(world, card.id, "2027-01-18")).totals as Row).chargesInCents, 1_000);
        }
    });
});

void test("R10: un adelanto hecho el dia del corte cuenta en el ciclo que abre", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        const card = await world.card(world.ana);
        const purchase = await world.purchase(world.ana, card.id);
        assert.equal((await world.advance(world.ana, String(purchase.id), { count: 1 })).status, 200);
        assert.equal(((await cycle(world, card.id, "2027-01-18")).totals as Row).chargesInCents, 2_000);
        assert.equal(((await cycle(world, card.id, "2026-12-18")).totals as Row).chargesInCents, 0);
    });
});

void test("R17: una tarjeta sin dia de corte no carga al registrar y conserva el calendario mensual", async () => {
    await withCutoffHttp(CUTOFF_NOON, async (world) => {
        const card = Account.create({
            id: randomUUID(),
            userId: world.ana.user.id,
            name: "Sin corte",
            type: AccountType.CREDIT,
            creditLimitInCents: 1_000_000,
            cutOffDayPurchaseCycle: PurchaseCycle.NEXT,
        });
        await world.app.repos.accountRepository.save(card);
        const purchase = await world.purchase(world.ana, card.id);
        assert.deepEqual([purchase.paidInstallments, purchase.nextChargeDate], [0, "2027-01-18"]);
        assert.equal((await movements(world, card.id)).length, 0);
    });
});
