import { test } from "node:test";
import assert from "node:assert/strict";
import { collect, oweWorld, read, seedDebt, accountPath } from "./support/own-vs-owed-world.js";
import { seedDebit, withCycleWorld } from "./support/statement-cycle-world.js";

type Row = Record<string, unknown>;

const BOARD = "/api/v1/tablero";
const AGGREGATE_KEYS = [
    "assetsInCents",
    "availableCreditInCents",
    "byType",
    "creditBalanceInFavorInCents",
    "creditLimitInCents",
    "creditUsedInCents",
    "creditUtilizationPercent",
    "installmentDebtInCents",
    "items",
    "netWorthInCents",
];

void test("R7 R8: tarjeta con deuda de gasto y de compra a plazos; debito con prestamo de efectivo; ejemplo de design.md", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const world = await oweWorld(app.repos, ana.user.id, "Tarjeta Azul");
        const debit = await seedDebit(app.repos, ana.user.id, "Nomina");
        await seedDebt(app.repos, {
            creditorUserId: ana.user.id,
            accountId: debit.id,
            amountInCents: 30_000,
            cashLoan: true,
        });

        const body = await read(app, ana, BOARD);
        const cards = (body.owes as Row).cards as Row[];
        assert.equal(cards.length, 1);
        assert.equal(cards[0].usedCreditInCents, 350_000);
        assert.equal(cards[0].totalDebtInCents, 510_000);
        assert.equal(cards[0].installmentDebtInCents, 160_000);
        assert.equal(cards[0].owedToMeInCents, 220_000);
        assert.equal(cards[0].ownShareInCents, 290_000);

        const accounts = body.accounts as Row;
        assert.deepEqual(Object.keys(accounts).sort(), AGGREGATE_KEYS);
        const items = accounts.items as Row[];
        const byName = (name: string) => items.find((item) => item.name === name) ?? {};
        assert.equal(byName("Tarjeta Azul").usedCreditInCents, 350_000);
        assert.deepEqual(
            [byName("Tarjeta Azul").owedToMeInCents, byName("Tarjeta Azul").ownShareInCents],
            [220_000, 290_000],
        );
        assert.deepEqual([byName("Nomina").owedToMeInCents, byName("Nomina").ownShareInCents], [30_000, null]);
        const cardItem = byName("Tarjeta Azul");
        assert.equal(cardItem.id, world.card.id);
    });
});

void test("R7 R8: cobro parcial y por cobrar mayor que la deuda dejan la parte propia en 0; efectivo sin parte propia", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const world = await oweWorld(app.repos, ana.user.id);
        await collect(app.repos, world.ana, 40_000);
        let card = ((await read(app, ana, BOARD)).owes as Row).cards as Row[];
        assert.deepEqual([card[0].owedToMeInCents, card[0].ownShareInCents], [180_000, 330_000]);

        await seedDebt(app.repos, { creditorUserId: ana.user.id, accountId: world.card.id, amountInCents: 700_000 });
        card = ((await read(app, ana, BOARD)).owes as Row).cards as Row[];
        assert.deepEqual([card[0].owedToMeInCents, card[0].ownShareInCents], [880_000, 0]);
        assert.equal(card[0].totalDebtInCents, 510_000);
    });
});

void test("R7 R8: cada cifra coincide valor por valor con /cuentas/{id}/resumen", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const first = await oweWorld(app.repos, ana.user.id, "Una");
        const second = await oweWorld(app.repos, ana.user.id, "Dos");
        await collect(app.repos, second.ana, 25_000);
        const debit = await seedDebit(app.repos, ana.user.id);
        await seedDebt(app.repos, {
            creditorUserId: ana.user.id,
            accountId: debit.id,
            amountInCents: 12_000,
            cashLoan: true,
        });

        const body = await read(app, ana, BOARD);
        const cards = (body.owes as Row).cards as Row[];
        const items = (body.accounts as Row).items as Row[];
        for (const accountId of [first.card.id, second.card.id, debit.id]) {
            const summary = await read(app, ana, accountPath(accountId, "resumen"));
            const item = items.find((entry) => entry.id === accountId) ?? {};
            assert.equal(item.owedToMeInCents, summary.owedToMeInCents);
            assert.equal(item.ownShareInCents, summary.ownShareInCents);
            const card = cards.find((entry) => entry.accountId === accountId);
            if (card !== undefined) {
                assert.equal(card.owedToMeInCents, summary.owedToMeInCents);
                assert.equal(card.ownShareInCents, summary.ownShareInCents);
            }
        }
        assert.equal(cards.length, 2);
    });
});

void test("R8: un usuario sin cuentas conserva las listas vacias", async () => {
    await withCycleWorld(async ({ app, beto }) => {
        const body = await read(app, beto, BOARD);
        assert.deepEqual((body.owes as Row).cards, []);
        assert.deepEqual((body.accounts as Row).items, []);
    });
});
