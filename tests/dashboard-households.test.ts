import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { GroupRole } from "../src/domain/enums.js";
import { withDashboardWorld } from "./support/dashboard-world.js";
import type { DashboardWorld } from "./support/dashboard-world.js";

type Row = Record<string, unknown>;

// Casa: ana debe 60000 a carla y 30000 a beto; beto le debe 120000 por un prestamo. Segundo hogar: ana debe 20000 a beto.
async function twoHouseholds(w: DashboardWorld) {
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
    return second;
}

const owes = async (w: DashboardWorld): Promise<Row> => (await w.board(w.ana)).owes as Row;
const owed = async (w: DashboardWorld): Promise<Row> => (await w.board(w.ana)).owed as Row;

void test("R6: households where the user owes, with members and the four concepts, ordered by what is owed", async () => {
    await withDashboardWorld(async (w) => {
        const second = await twoHouseholds(w);
        const households = (await owes(w)).households as Row[];
        assert.deepEqual(
            households.map((h) => [h.groupId, h.name, h.iOweInCents, h.owedToMeInCents, h.netInCents]),
            [
                [w.group.id, "Casa", 60_000, 90_000, 30_000],
                [second.id, "Casa", 20_000, 0, -20_000],
            ],
        );
        const [casa] = households;
        assert.deepEqual(
            (casa.members as Row[]).map((m) => [m.userId, m.name, m.netInCents]),
            [
                [w.beto.user.id, "Beto", 90_000],
                [w.carla.user.id, "Carla", -60_000],
            ],
        );
        assert.deepEqual(
            (casa.byConcept as Row[]).map((c) => c.concept),
            ["LOAN", "HOUSEHOLD_EXPENSE", "SETTLEMENT", "PERSONAL_DEBT"],
        );
        const concepts: Record<string, Row> = Object.fromEntries(
            (casa.byConcept as Row[]).map((c) => [String(c.concept), c]),
        );
        assert.equal(concepts.LOAN.owedToMeInCents, 120_000);
        assert.equal(concepts.HOUSEHOLD_EXPENSE.iOweInCents, 110_000);
        assert.equal(concepts.PERSONAL_DEBT.lineCount, 0);
        assert.equal(
            (casa.byConcept as Row[]).reduce((sum, c) => sum + Number(c.netInCents), 0),
            casa.netInCents,
        );
    });
});

void test("R6 R14: each household equals GET /grupos/{id}/mi-parte of the same household", async () => {
    await withDashboardWorld(async (w) => {
        const second = await twoHouseholds(w);
        const households = [...((await owes(w)).households as Row[]), ...((await owed(w)).households as Row[])];
        for (const household of households) {
            const share = (await w.app.call("GET", w.path("", String(household.groupId)), w.ana)).body.data as Row;
            assert.equal(household.owedToMeInCents, share.owedToMeInCents);
            assert.equal(household.iOweInCents, share.iOweInCents);
            assert.equal(household.netInCents, share.netInCents);
            assert.deepEqual(
                (household.members as Row[]).map((m) => ({ userId: m.userId, netInCents: m.netInCents })),
                share.counterparties,
            );
        }
        assert.equal(new Set(households.map((h) => h.groupId)).size, 2);
        assert.ok(households.some((h) => h.groupId === second.id));
    });
});

void test("R6 R9: a household where nothing is owed or due appears in neither list, and a read-only member still sees hers", async () => {
    await withDashboardWorld(async (w) => {
        await w.expense(w.ana, [
            [w.ana, 1_000],
            [w.carla, 1_000],
        ]);
        await w.app.seedGroup(w.ana.user, [[w.lector.user, GroupRole.READER]]);
        assert.deepEqual((await owes(w)).households, []);
        assert.equal(((await owed(w)).households as Row[]).length, 1);
        const reader = (await w.board(w.lector)).owes as Row;
        assert.deepEqual(reader.households, []);
        assert.equal(((await w.board(w.carla)).owes as Row).households instanceof Array, true);
        assert.equal((((await w.board(w.carla)).owes as Row).households as Row[])[0].iOweInCents, 1_000);
    });
});

void test("R6: with 21 households only the 20 oldest by joinedAt are used and the flag is true; with 20 it is false", async () => {
    await withDashboardWorld(async (w) => {
        await w.repos.groupMembershipRepository.remove(w.group.id, w.ana.user.id);
        const groups = [];
        for (let index = 0; index < 21; index += 1) {
            const group = await w.app.seedGroup(w.ana.user, [[w.beto.user, GroupRole.MEMBER]]);
            await w.repos.groupMembershipRepository.save(
                GroupMembership.restore({
                    groupId: group.id,
                    userId: w.ana.user.id,
                    role: GroupRole.GROUP_ADMIN,
                    joinedAt: new Date(Date.UTC(2026, 0, 1 + index)),
                }),
            );
            await w.expense(
                w.beto,
                [
                    [w.ana, 100],
                    [w.beto, 100],
                ],
                {},
                group.id,
            );
            groups.push(group.id);
        }
        const body = (await w.board(w.ana)).owes as Row;
        const listed = (body.households as Row[]).map((h) => h.groupId);
        assert.equal(listed.length, 20);
        assert.equal(body.householdsTruncated, true);
        assert.ok(!listed.includes(groups[20]));
        assert.equal(((await w.board(w.ana)).owed as Row).householdsTruncated, true);
        assert.equal((body.month as Row).householdsInCents, 2_000);

        await w.repos.groupMembershipRepository.remove(groups[20], w.ana.user.id);
        const exact = (await w.board(w.ana)).owes as Row;
        assert.equal(exact.householdsTruncated, false);
        assert.equal((exact.households as Row[]).length, 20);
    });
});
