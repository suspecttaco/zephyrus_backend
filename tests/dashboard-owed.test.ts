import { test } from "node:test";
import assert from "node:assert/strict";
import { withDashboardWorld } from "./support/dashboard-world.js";

type Row = Record<string, unknown>;

void test("R9 R10: personal debts per contact with partial collections, a loan and a household expense, with totals", async () => {
    await withDashboardWorld(async (w) => {
        const cash = await w.debit(w.ana, 1_000_000);
        const [carlos, diana, eva] = [
            await w.contact(w.ana, "Carlos"),
            await w.contact(w.ana, "Diana"),
            await w.contact(w.ana, "Eva"),
        ];
        const d1 = await w.personalDebt(w.ana, carlos, cash.id, 90_000, "Cena");
        await w.personalDebt(w.ana, carlos, cash.id, 30_000, "Taxi");
        await w.personalDebt(w.ana, diana, cash.id, 50_000);
        await w.personalDebt(w.ana, eva, cash.id, 5_000);
        await w.charge(w.ana, d1, 10_000);
        await w.loan(w.ana, w.beto, 120_000);
        await w.expense(w.ana, [
            [w.beto, 40_000],
            [w.ana, 40_000],
        ]);

        const body = await w.board(w.ana);
        const owed = body.owed as Row;
        assert.equal(owed.householdsInCents, 160_000);
        assert.equal(owed.personalDebtsInCents, 165_000);
        assert.equal(owed.totalInCents, 325_000);
        assert.equal(body.netInCents, 325_000);
        const persons = owed.persons as Row[];
        assert.deepEqual(
            persons.map((p) => [p.kind, p.name, p.owedToMeInCents]),
            [
                ["CONTACT", "Carlos", 110_000],
                ["USER", "Beto", 160_000],
                ["CONTACT", "Diana", 50_000],
                ["CONTACT", "Eva", 5_000],
            ].sort((a, b) => Number(b[2]) - Number(a[2])),
        );
        const carlosRow = persons.find((p) => p.name === "Carlos") ?? assert.fail("Carlos missing");
        assert.equal(carlosRow.id, carlos);
        assert.equal(carlosRow.dueNowInCents, 110_000);
        assert.equal(carlosRow.iOweInCents, 0);
        const personal = (carlosRow.byConcept as Row[]).find((c) => c.concept === "PERSONAL_DEBT");
        assert.deepEqual([personal?.owedToMeInCents, personal?.lineCount], [110_000, 2]);
        const beto = persons.find((p) => p.name === "Beto") ?? assert.fail("Beto missing");
        const concepts: Record<string, unknown> = Object.fromEntries(
            (beto.byConcept as Row[]).map((c) => [String(c.concept), c.netInCents]),
        );
        assert.deepEqual(concepts, { LOAN: 120_000, HOUSEHOLD_EXPENSE: 40_000, SETTLEMENT: 0, PERSONAL_DEBT: 0 });
        assert.equal(
            (beto.byConcept as Row[]).reduce((sum, c) => sum + Number(c.netInCents), 0),
            beto.netInCents,
        );
    });
});

void test("R9 R14: contacts match /deudas-personales/resumen and the households match /mi-parte", async () => {
    await withDashboardWorld(async (w) => {
        const cash = await w.debit(w.ana, 500_000);
        const carlos = await w.contact(w.ana, "Carlos");
        await w.personalDebt(w.ana, carlos, cash.id, 70_000);
        await w.loan(w.ana, w.beto, 25_000);
        const summary = (await w.app.call("GET", "/api/v1/deudas-personales/resumen", w.ana)).body;
        const owed = (await w.board(w.ana)).owed as Row;
        assert.equal(owed.personalDebtsInCents, summary.totalRemainingInCents);
        const [contact] = (owed.persons as Row[]).filter((p) => p.kind === "CONTACT");
        const [source] = summary.byContact as Row[];
        assert.deepEqual(
            [contact.id, contact.name, contact.owedToMeInCents, contact.dueNowInCents],
            [source.contactId, source.contactName, source.remainingInCents, source.dueNowInCents],
        );
        const share = (await w.app.call("GET", w.path(), w.ana)).body.data as Row;
        assert.equal(owed.householdsInCents, share.owedToMeInCents);
    });
});

void test("R9: a person in both directions appears in both lists and settled personal debts disappear", async () => {
    await withDashboardWorld(async (w) => {
        const cash = await w.debit(w.ana, 100_000);
        const carlos = await w.contact(w.ana, "Carlos");
        const debt = await w.personalDebt(w.ana, carlos, cash.id, 1_000);
        await w.charge(w.ana, debt, 1_000);
        await w.loan(w.ana, w.beto, 5_000);
        await w.expense(w.carla, [
            [w.ana, 3_000],
            [w.carla, 3_000],
        ]);
        const body = await w.board(w.ana);
        assert.equal(
            ((body.owed as Row).persons as Row[]).some((p) => p.kind === "CONTACT"),
            false,
        );
        assert.equal((body.owed as Row).personalDebtsInCents, 0);
        assert.deepEqual(
            ((body.owes as Row).persons as Row[]).map((p) => p.name),
            ["Carla"],
        );
        assert.equal(body.netInCents, 5_000 - 3_000);
    });
});
