import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole } from "../src/domain/enums.js";
import { withDashboardWorld } from "./support/dashboard-world.js";
import type { DashboardWorld } from "./support/dashboard-world.js";

type Row = Record<string, unknown>;

// Beto: +90000 en Casa y -20000 en el segundo hogar. Carla: -60000 en Casa. Dora: nada.
async function scenario(w: DashboardWorld) {
    await w.expense(w.carla, [
        [w.ana, 80_000],
        [w.carla, 80_000],
    ]);
    await w.loan(w.ana, w.beto, 120_000);
    await w.householdDebt(w.beto, w.ana, 30_000);
    await w.settle(w.ana, w.carla, 20_000);
    const second = await w.app.seedGroup(w.ana.user, [[w.beto.user, GroupRole.MEMBER]]);
    await w.expense(
        w.beto,
        [
            [w.ana, 20_000],
            [w.beto, 20_000],
        ],
        {},
        second.id,
    );
}

void test("R7: the same person in two households adds each pair without netting across households", async () => {
    await withDashboardWorld(async (w) => {
        await scenario(w);
        const body = await w.board(w.ana);
        const owes = (body.owes as Row).persons as Row[];
        const owed = (body.owed as Row).persons as Row[];
        const betoOwes = owes.find((p) => p.id === w.beto.user.id);
        const betoOwed = owed.find((p) => p.id === w.beto.user.id);
        assert.ok(betoOwes && betoOwed);
        for (const beto of [betoOwes, betoOwed]) {
            assert.deepEqual(
                [beto.kind, beto.name, beto.owedToMeInCents, beto.iOweInCents, beto.netInCents, beto.dueNowInCents],
                ["USER", "Beto", 90_000, 20_000, 70_000, null],
            );
        }
        assert.deepEqual(betoOwes, betoOwed);
        assert.ok(!owes.some((p) => p.id === w.dora.user.id), "a person without debt is excluded");
    });
});

void test("R7: iOwe lists are ordered by amount, then name, then id; USER amounts add up to the household total", async () => {
    await withDashboardWorld(async (w) => {
        await scenario(w);
        await w.expense(w.dora, [
            [w.ana, 60_000],
            [w.dora, 60_000],
        ]);
        const body = await w.board(w.ana);
        const owes = body.owes as Row;
        const persons = owes.persons as Row[];
        assert.deepEqual(
            persons.map((p) => [p.name, p.iOweInCents]),
            [
                ["Carla", 60_000],
                ["Dora", 60_000],
                ["Beto", 20_000],
            ],
        );
        assert.equal(
            persons.filter((p) => p.kind === "USER").reduce((sum, p) => sum + Number(p.iOweInCents), 0),
            (owes.month as Row).householdsInCents,
        );
        for (const person of persons) {
            assert.equal(person.netInCents, Number(person.owedToMeInCents) - Number(person.iOweInCents));
            assert.equal((person.byConcept as Row[]).length, 4);
        }
    });
});

void test("R8: a former member has a null name, a current member shows only User.name and no email leaks", async () => {
    await withDashboardWorld(async (w) => {
        await scenario(w);
        await w.repos.groupMembershipRepository.remove(w.group.id, w.carla.user.id);
        const body = await w.board(w.ana);
        const persons = (body.owes as Row).persons as Row[];
        const carla = persons.find((p) => p.id === w.carla.user.id);
        assert.ok(carla);
        assert.equal(carla.name, null);
        assert.equal(persons.find((p) => p.id === w.beto.user.id)?.name, "Beto");
        const text = JSON.stringify(body);
        assert.ok(!text.includes("@example.test"), "no email in the body");
        assert.ok(!text.includes("Carla"), "the former member's name never appears");
        assert.ok(!text.includes("Dora") && !text.includes("Ajeno"), "users without a shared balance never appear");
        for (const person of persons) {
            assert.deepEqual(
                Object.keys(person).sort(),
                [
                    "byConcept",
                    "dueNowInCents",
                    "id",
                    "iOweInCents",
                    "kind",
                    "name",
                    "netInCents",
                    "owedToMeInCents",
                ].sort(),
            );
        }
    });
});
