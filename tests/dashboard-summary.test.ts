import { test } from "node:test";
import assert from "node:assert/strict";
import { DASHBOARD_KEYS, DASHBOARD_NOW, withDashboardWorld } from "./support/dashboard-world.js";

type Row = Record<string, unknown>;

void test("R1: a user without data gets 200, the exact keys, zeros and empty arrays", async () => {
    await withDashboardWorld(async (w) => {
        const reply = await w.get(w.ajeno);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        const body = reply.body;
        assert.deepEqual(Object.keys(body).sort(), DASHBOARD_KEYS);
        assert.equal(body.generatedAt, DASHBOARD_NOW.toISOString());
        assert.equal(body.today, "2026-12-12");
        assert.equal(body.month, "2026-12");
        assert.equal(body.netInCents, 0);
        assert.equal(body.reconciled, true);
        const owes = body.owes as Row;
        assert.deepEqual(owes.month, { month: "2026-12", cardsInCents: 0, householdsInCents: 0, totalInCents: 0 });
        assert.deepEqual([owes.cards, owes.households, owes.persons], [[], [], []]);
        assert.equal(owes.householdsTruncated, false);
        assert.deepEqual(body.owed, {
            totalInCents: 0,
            householdsInCents: 0,
            personalDebtsInCents: 0,
            households: [],
            householdsTruncated: false,
            persons: [],
        });
        assert.deepEqual(body.upcoming, { windowDays: 30, items: [], truncated: false });
        assert.deepEqual(body.recentMovements, []);
        assert.deepEqual(body.monthMovements, {
            incomeInCents: 0,
            expenseInCents: 0,
            transferInCents: 0,
            netInCents: 0,
            incomeCount: 0,
            expenseCount: 0,
            transferCount: 0,
        });
        const accounts = body.accounts as Row;
        assert.equal(accounts.netWorthInCents, 0);
        assert.deepEqual([accounts.byType, accounts.items], [[], []]);
    });
});

void test("R1 R11: the design example from the spec, end to end with the fixed clock", async () => {
    await withDashboardWorld(async (w) => {
        const { azul, roja } = await w.designExample();
        const body = await w.board(w.ana);
        assert.deepEqual(Object.keys(body).sort(), DASHBOARD_KEYS);

        const accounts = body.accounts as Row;
        assert.equal(accounts.assetsInCents, 1_390_000);
        assert.equal(accounts.creditUsedInCents, 350_000);
        assert.equal(accounts.netWorthInCents, 1_040_000);
        assert.deepEqual(
            (accounts.byType as Row[]).map((row) => [row.type, row.count]),
            [
                ["DEBIT", 2],
                ["CREDIT", 2],
            ],
        );

        const owes = body.owes as Row;
        assert.deepEqual(
            (owes.cards as Row[]).map((card) => [card.accountId, card.dueThisMonthInCents]),
            [
                [azul.id, 350_000],
                [roja.id, 0],
            ],
        );
        assert.equal((owes.cards as Row[])[0].nextPaymentDueDate, "2027-01-04");
        assert.equal((owes.cards as Row[])[0].currentPaymentDueDate, null);
        assert.deepEqual(owes.month, {
            month: "2026-12",
            cardsInCents: 350_000,
            householdsInCents: 80_000,
            totalInCents: 430_000,
        });
        const [casa] = owes.households as Row[];
        assert.equal(casa.groupId, w.group.id);
        assert.equal(casa.iOweInCents, 80_000);
        const [carla] = owes.persons as Row[];
        assert.deepEqual(
            [carla.kind, carla.id, carla.iOweInCents, carla.netInCents],
            ["USER", w.carla.user.id, 80_000, -80_000],
        );

        const owed = body.owed as Row;
        assert.equal(owed.totalInCents, 230_000);
        assert.equal(owed.householdsInCents, 120_000);
        assert.equal(owed.personalDebtsInCents, 110_000);
        assert.deepEqual(
            (owed.persons as Row[]).map((person) => [person.kind, person.name, person.owedToMeInCents]),
            [
                ["USER", "Beto", 120_000],
                ["CONTACT", "Carlos", 110_000],
            ],
        );
        assert.equal(body.netInCents, -200_000);

        // Ana es acreedora neta en el hogar (+40000): el plan de pagos de /mi-parte no la lista como deudora.
        const upcoming = body.upcoming as Row;
        assert.deepEqual(
            (upcoming.items as Row[]).map((item) => [item.kind, item.dueDate, item.amountInCents]),
            [
                ["CARD_PAYMENT", "2026-12-05", 350_000],
                ["INSTALLMENT", "2026-12-15", 40_000],
            ],
        );
    });
});
