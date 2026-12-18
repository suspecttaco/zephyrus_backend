import { test } from "node:test";
import assert from "node:assert/strict";
import { PersonalDebtCancelReason } from "../src/domain/enums.js";
import type { EntitiesApp, Actor } from "./support/entities-support.js";
import { accountPath, oweWorld, read, seedDebt } from "./support/own-vs-owed-world.js";
import { seedDebit, withCycleWorld } from "./support/statement-cycle-world.js";

type Row = Record<string, unknown>;

const NEW_KEYS = new Set(["owedToMeInCents", "ownShareInCents"]);
const NEW_TOTALS = new Set(["owedFromChargesInCents", "owedFromProjectedInCents", ...NEW_KEYS]);

function without(row: Row, drop: ReadonlySet<string>): Row {
    return Object.fromEntries(Object.entries(row).filter(([key]) => !drop.has(key)));
}

async function snapshot(app: EntitiesApp, who: Actor, cardId: string, debitId: string) {
    const summary = await read(app, who, accountPath(cardId, "resumen"));
    const cycle = await read(app, who, accountPath(cardId, "ciclos"));
    const board = await read(app, who, "/api/v1/tablero");
    const accounts = board.accounts as Row;
    const owes = board.owes as Row;
    return {
        summary: without(summary, NEW_KEYS),
        debitSummary: without(await read(app, who, accountPath(debitId, "resumen")), NEW_KEYS),
        totals: without(cycle.totals as Row, NEW_TOTALS),
        projected: (cycle.projected as Row[]).map((item) => without(item, NEW_KEYS)),
        cards: (owes.cards as Row[]).map((card) => without(card, NEW_KEYS)),
        month: owes.month,
        aggregate: { ...accounts, items: (accounts.items as Row[]).map((item) => without(item, NEW_KEYS)) },
    };
}

void test("R9: ninguna cifra existente cambia con o sin deudas ligadas a las cuentas", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const world = await oweWorld(app.repos, ana.user.id);
        const debit = await seedDebit(app.repos, ana.user.id);
        const loan = await seedDebt(app.repos, {
            creditorUserId: ana.user.id,
            accountId: debit.id,
            amountInCents: 30_000,
            cashLoan: true,
        });
        const withDebts = await snapshot(app, ana, world.card.id, debit.id);
        const cancel = (debt: typeof loan) =>
            app.repos.personalDebtRepository.save(debt.cancel(PersonalDebtCancelReason.CREDITOR, new Date()));
        for (const debt of [world.ana, world.carlos, loan]) await cancel(debt);
        const without0 = await snapshot(app, ana, world.card.id, debit.id);
        assert.deepEqual(withDebts, without0);
    });
});

void test("R9: /cuentas/cortes y /deudas-personales/resumen no ganan llaves", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const world = await oweWorld(app.repos, ana.user.id);
        const cutoffs = await read(app, ana, "/api/v1/cuentas/cortes");
        const rows = (cutoffs.data ?? cutoffs) as Row[];
        for (const row of rows) {
            assert.ok(!("owedToMeInCents" in row) && !("ownShareInCents" in row));
        }
        assert.equal(world.card.id, rows[0].accountId);
        const debts = await read(app, ana, "/api/v1/deudas-personales/resumen");
        assert.deepEqual(Object.keys(debts).sort(), ["byContact", "count", "dueNowInCents", "totalRemainingInCents"]);
    });
});
