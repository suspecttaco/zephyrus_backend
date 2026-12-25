import { test } from "node:test";
import assert from "node:assert/strict";
import { MovementType, PersonalDebtCancelReason } from "../src/domain/enums.js";
import { accountPath, collect, oweWorld, read, seedDebt } from "./support/own-vs-owed-world.js";
import { seedDebit, seedMovement, seedRecurring, withCycleWorld } from "./support/statement-cycle-world.js";

type Row = Record<string, unknown>;

const OWED_KEYS = ["owedFromChargesInCents", "owedFromProjectedInCents", "owedToMeInCents", "ownShareInCents"];

void test("R4 R5 R6: ciclo en curso con cargo comun, mensualidad cargada; la siguiente se proyecta en el ciclo que abre", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const world = await oweWorld(app.repos, ana.user.id);
        const body = await read(app, ana, accountPath(world.card.id, "ciclos"));
        const totals = body.totals as Row;
        assert.deepEqual(totals, {
            chargesInCents: 140_000,
            chargesCount: 2,
            creditsInCents: 0,
            creditsCount: 0,
            projectedInCents: 0,
            projectedCount: 0,
            cycleTotalInCents: 140_000,
            owedFromChargesInCents: 120_000,
            owedFromProjectedInCents: 0,
            owedToMeInCents: 120_000,
            ownShareInCents: 20_000,
            statementBalanceInCents: null,
            statementPaidInCents: null,
            payableInCents: null,
        });
        assert.deepEqual(body.projected, []);
        const opening = await read(app, ana, `${accountPath(world.card.id, "ciclos")}?cutOffDate=2027-01-15`);
        assert.deepEqual(
            (opening.projected as Row[]).map((item) => [
                item.installmentNumber,
                item.amountInCents,
                item.owedToMeInCents,
            ]),
            [[3, 40_000, 20_000]],
        );
    });
});

void test("R4 R5: cobro parcial de la deuda del gasto y cobro FIFO de la compra", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const world = await oweWorld(app.repos, ana.user.id);
        await collect(app.repos, world.ana, 40_000);
        let totals = (await read(app, ana, accountPath(world.card.id, "ciclos"))).totals as Row;
        assert.deepEqual(
            OWED_KEYS.map((key) => totals[key]),
            [80_000, 0, 80_000, 60_000],
        );

        // 30000 cubren la cuota 1 y la mitad de la 2: de la 2 restan 10000.
        await collect(app.repos, world.carlos, 30_000);
        totals = (await read(app, ana, accountPath(world.card.id, "ciclos"))).totals as Row;
        assert.deepEqual(
            OWED_KEYS.map((key) => totals[key]),
            [70_000, 0, 70_000, 70_000],
        );
    });
});

void test("R4: dos deudas en un cargo suman con tope en el monto del cargo; liquidada, cancelada, otra cuenta, abono y otro ciclo no suman", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const world = await oweWorld(app.repos, ana.user.id);
        const debit = await seedDebit(app.repos, ana.user.id);
        await seedDebt(app.repos, {
            creditorUserId: ana.user.id,
            accountId: world.card.id,
            amountInCents: 30_000,
            movementId: world.dinnerId,
        });
        await seedDebt(app.repos, {
            creditorUserId: ana.user.id,
            accountId: world.card.id,
            amountInCents: 9_000,
            movementId: world.dinnerId,
            collectedInCents: 9_000,
        });
        await seedDebt(app.repos, {
            creditorUserId: ana.user.id,
            accountId: world.card.id,
            amountInCents: 9_000,
            movementId: world.dinnerId,
            cancelled: true,
        });
        await seedDebt(app.repos, {
            creditorUserId: ana.user.id,
            accountId: debit.id,
            amountInCents: 9_000,
            movementId: world.dinnerId,
        });
        const income = await seedMovement(app.repos, {
            accountId: world.card.id,
            type: MovementType.INCOME,
            cents: 8_000,
            date: "2026-12-02T18:00:00.000Z",
        });
        await seedDebt(app.repos, {
            creditorUserId: ana.user.id,
            accountId: world.card.id,
            amountInCents: 8_000,
            movementId: income.id,
        });
        const old = await seedMovement(app.repos, {
            accountId: world.card.id,
            cents: 50_000,
            date: "2026-10-20T18:00:00.000Z",
        });
        await seedDebt(app.repos, {
            creditorUserId: ana.user.id,
            accountId: world.card.id,
            amountInCents: 50_000,
            movementId: old.id,
        });

        const totals = (await read(app, ana, accountPath(world.card.id, "ciclos"))).totals as Row;
        // Cena: 100000 + 30000 con tope en 100000; mensualidad 2: 20000.
        assert.deepEqual(
            OWED_KEYS.map((key) => totals[key]),
            [120_000, 0, 120_000, 20_000],
        );
        assert.equal(totals.creditsInCents, 8_000);
    });
});

void test("R5: pago recurrente aporta 0, mensualidad adelantada fuera del calendario y compra cancelada", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const world = await oweWorld(app.repos, ana.user.id);
        await seedRecurring(app.repos, { userId: ana.user.id, accountId: world.card.id, payDay: 12 });
        world.purchase.advanceInstallments(1);
        await app.repos.installmentPurchaseRepository.save(world.purchase);
        const opening = `${accountPath(world.card.id, "ciclos")}?cutOffDate=2027-01-15`;
        const body = await read(app, ana, opening);
        const projected = body.projected as Row[];
        assert.deepEqual(
            projected.map((item) => [item.kind, item.installmentNumber, item.owedToMeInCents]),
            [
                ["INSTALLMENT", 3, 20_000],
                ["RECURRING_PAYMENT", null, 0],
            ],
        );
        const totals = body.totals as Row;
        assert.deepEqual([totals.owedFromProjectedInCents, totals.projectedInCents], [20_000, 99_900]);
        assert.equal(totals.ownShareInCents, 79_900);

        const cancelled = world.carlos.cancel(PersonalDebtCancelReason.PURCHASE_CANCELLED, new Date());
        await app.repos.personalDebtRepository.save(cancelled);
        const after = (await read(app, ana, accountPath(world.card.id, "ciclos"))).totals as Row;
        assert.deepEqual([after.owedFromChargesInCents, after.owedFromProjectedInCents], [100_000, 0]);
    });
});

void test("R6: ciclo cerrado sin parte propia, ciclo futuro con ambas cifras", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const world = await oweWorld(app.repos, ana.user.id);
        const old = await seedMovement(app.repos, {
            accountId: world.card.id,
            cents: 30_000,
            date: "2026-11-01T18:00:00.000Z",
        });
        const debt = await seedDebt(app.repos, {
            creditorUserId: ana.user.id,
            accountId: world.card.id,
            amountInCents: 30_000,
            movementId: old.id,
        });

        const closed = await read(app, ana, `${accountPath(world.card.id, "ciclos")}?cutOffDate=2026-11-15`);
        assert.equal((closed.cycle as Row).status, "CLOSED");
        const closedTotals = closed.totals as Row;
        assert.deepEqual(
            OWED_KEYS.map((key) => closedTotals[key]),
            [30_000, 0, 30_000, null],
        );
        assert.equal(closedTotals.cycleTotalInCents, 30_000);

        await collect(app.repos, debt, 30_000);
        const paid = (await read(app, ana, `${accountPath(world.card.id, "ciclos")}?cutOffDate=2026-11-15`))
            .totals as Row;
        assert.deepEqual(
            OWED_KEYS.map((key) => paid[key]),
            [0, 0, 0, null],
        );

        const future = await read(app, ana, `${accountPath(world.card.id, "ciclos")}?cutOffDate=2027-01-15`);
        assert.equal((future.cycle as Row).status, "FUTURE");
        const futureTotals = future.totals as Row;
        assert.deepEqual(
            OWED_KEYS.map((key) => futureTotals[key]),
            [0, 20_000, 20_000, 20_000],
        );
        assert.deepEqual(
            (future.projected as Row[]).map((item) => [item.installmentNumber, item.owedToMeInCents]),
            [[3, 20_000]],
        );
    });
});

void test("R6: los totales son los mismos en la pagina 1 y la 2", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const world = await oweWorld(app.repos, ana.user.id);
        const path = accountPath(world.card.id, "ciclos");
        const first = await read(app, ana, `${path}?page=1&limit=1`);
        const second = await read(app, ana, `${path}?page=2&limit=1`);
        assert.deepEqual(second.totals, first.totals);
        assert.equal((first.totals as Row).owedToMeInCents, 120_000);
        assert.notDeepEqual(first.data, second.data);
    });
});
