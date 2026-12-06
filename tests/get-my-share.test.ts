import { test } from "node:test";
import assert from "node:assert/strict";
import { GetGroupDebts } from "../src/application/use-cases/groups/get-group-debts.js";
import { GetMyShareDetail } from "../src/application/use-cases/my-share/get-my-share-detail.js";
import { GetMyShare } from "../src/application/use-cases/my-share/get-my-share.js";
import type { MyShareDependencies } from "../src/application/use-cases/my-share/my-share-loader.js";
import type { AuthenticatedContext } from "../src/application/request-context.js";
import { UserRole } from "../src/domain/enums.js";
import { ForbiddenError, NotFoundError } from "../src/domain/errors.js";
import type { CrossBalance } from "../src/domain/entities/cross-balance.js";
import type { ICrossBalanceRepository } from "../src/domain/repositories/cross-balance-repository.js";
import { counting } from "./support/counting-repositories.js";
import { withMyShareWorld } from "./support/my-share-http.js";
import type { MyShareWorld } from "./support/my-share-http.js";

const NOW = new Date("2026-12-05T18:00:00.000Z");
const context = (world: MyShareWorld, who: { user: { id: string } }, role = UserRole.MEMBER): AuthenticatedContext => ({
    ownerUserId: who.user.id,
    role,
});

function dependencies(world: MyShareWorld, overrides: Partial<MyShareDependencies> = {}): MyShareDependencies {
    const repos = world.app.repos;
    return {
        groups: repos.groupRepository,
        memberships: repos.groupMembershipRepository,
        crossBalances: repos.crossBalanceRepository,
        expenses: repos.expenseRepository,
        participations: repos.expenseParticipationRepository,
        loans: repos.loanRepository,
        loanPayments: repos.loanPaymentRepository,
        debts: repos.householdDebtRepository,
        collections: repos.householdDebtCollectionRepository,
        settlements: repos.settlementRepository,
        shoppingLists: repos.shoppingListRepository,
        ...overrides,
    };
}

function crossBalancesReturning(
    inner: ICrossBalanceRepository,
    reads: (call: number) => Promise<CrossBalance[]>,
): { repo: ICrossBalanceRepository; calls: () => number } {
    let calls = 0;
    return {
        calls: () => calls,
        repo: {
            findByGroup: () => reads((calls += 1)),
            lockGroup: (groupId) => inner.lockGroup(groupId),
            findPairsForUpdate: (groupId, pairs) => inner.findPairsForUpdate(groupId, pairs),
            applyDeltas: (groupId, deltas) => inner.applyDeltas(groupId, deltas),
        },
    };
}

void test("R2, R3, R4, R1: the use case reproduces the numeric scenario and equals the live net", async () => {
    await withMyShareWorld(async (w) => {
        await w.designScenario();
        const summary = await new GetMyShare(dependencies(w), () => NOW).execute({
            context: context(w, w.ana),
            groupId: w.group.id,
        });
        assert.equal(summary.netInCents, 4_000);
        assert.equal(summary.netInCents, (await w.nets()).get(w.ana.user.id));
        assert.equal(summary.owedToMeInCents - summary.iOweInCents, summary.netInCents);
        assert.equal(summary.reconciled, true);
        assert.equal(summary.generatedAt, NOW);
        assert.deepEqual(summary.counterparties, [
            { userId: w.carla.user.id, netInCents: 3_500 },
            { userId: w.beto.user.id, netInCents: 500 },
        ]);
        assert.deepEqual(
            summary.byOrigin.map((entry) => [entry.origin, entry.netInCents]),
            [
                ["EXPENSE", 6_000],
                ["SHOPPING_LIST", -1_500],
                ["UTILITY", -1_000],
                ["HOUSEHOLD_DEBT", 2_000],
                ["LOAN", -1_000],
                ["PAYMENT", -500],
            ],
        );
    });
});

void test("R2: a member who owes everyone gets a negative net split into iOwe only", async () => {
    await withMyShareWorld(async (w) => {
        await w.designScenario();
        const summary = await new GetMyShare(dependencies(w)).execute({
            context: context(w, w.carla),
            groupId: w.group.id,
        });
        assert.equal(summary.netInCents, (await w.nets()).get(w.carla.user.id));
        assert.equal(summary.owedToMeInCents - summary.iOweInCents, summary.netInCents);
        assert.equal(
            summary.counterparties.reduce((sum, row) => sum + row.netInCents, 0),
            summary.netInCents,
        );
    });
});

void test("R15: pendingPayments equals the /deudas plan filtered by the requester, same order and roles", async () => {
    await withMyShareWorld(async (w) => {
        await w.designScenario();
        const deps = dependencies(w);
        const plan = await new GetGroupDebts(deps.groups, deps.memberships, deps.crossBalances).execute({
            context: context(w, w.ana),
            groupId: w.group.id,
        });
        for (const who of [w.ana, w.beto, w.carla, w.dora]) {
            const summary = await new GetMyShare(deps).execute({ context: context(w, who), groupId: w.group.id });
            const expected = plan
                .filter((payment) => payment.debtorId === who.user.id || payment.creditorId === who.user.id)
                .map((payment) => ({
                    ...payment,
                    role: payment.debtorId === who.user.id ? "debtor" : "creditor",
                }));
            assert.deepEqual(summary.pendingPayments, expected);
        }
    });
});

void test("R11: a stale first read of the balances is retried and ends reconciled without a warning", async () => {
    await withMyShareWorld(async (w) => {
        await w.designScenario();
        const real = w.app.repos.crossBalanceRepository;
        const double = crossBalancesReturning(real, (call) =>
            call === 1 ? Promise.resolve([]) : real.findByGroup(w.group.id),
        );
        const warnings: unknown[][] = [];
        const summary = await new GetMyShare(
            dependencies(w, { crossBalances: double.repo, logger: { warn: (...args) => void warnings.push(args) } }),
        ).execute({ context: context(w, w.ana), groupId: w.group.id });
        assert.equal(double.calls(), 2);
        assert.equal(summary.reconciled, true);
        assert.deepEqual(warnings, []);
    });
});

void test("R11: a persistent mismatch is retried 3 times, answers the derived data with reconciled=false and logs once", async () => {
    await withMyShareWorld(async (w) => {
        await w.designScenario();
        const double = crossBalancesReturning(w.app.repos.crossBalanceRepository, () => Promise.resolve([]));
        const warnings: unknown[][] = [];
        const summary = await new GetMyShare(
            dependencies(w, { crossBalances: double.repo, logger: { warn: (...args) => void warnings.push(args) } }),
        ).execute({ context: context(w, w.ana), groupId: w.group.id });
        assert.equal(double.calls(), 3);
        assert.equal(summary.reconciled, false);
        assert.equal(summary.netInCents, 4_000);
        assert.deepEqual(warnings, [["my_share_not_reconciled", { groupId: w.group.id, userId: w.ana.user.id }]]);
    });
});

void test("R11: the detail also answers (no error) when the data never reconciles", async () => {
    await withMyShareWorld(async (w) => {
        await w.designScenario();
        const double = crossBalancesReturning(w.app.repos.crossBalanceRepository, () => Promise.resolve([]));
        const page = await new GetMyShareDetail(
            dependencies(w, { crossBalances: double.repo, logger: { warn: () => undefined } }),
        ).execute({ context: context(w, w.ana), groupId: w.group.id, filters: {}, query: { page: 1, limit: 50 } });
        assert.equal(page.total, 7);
    });
});

void test("R16, R20: reading never writes and never touches the group view cache", async () => {
    await withMyShareWorld(async (w) => {
        await w.designScenario();
        const repos = w.app.repos;
        const wrapped = {
            groups: counting(repos.groupRepository),
            memberships: counting(repos.groupMembershipRepository),
            crossBalances: counting(repos.crossBalanceRepository),
            expenses: counting(repos.expenseRepository),
            participations: counting(repos.expenseParticipationRepository),
            loans: counting(repos.loanRepository),
            loanPayments: counting(repos.loanPaymentRepository),
            debts: counting(repos.householdDebtRepository),
            collections: counting(repos.householdDebtCollectionRepository),
            settlements: counting(repos.settlementRepository),
            shoppingLists: counting(repos.shoppingListRepository),
        };
        const deps = Object.fromEntries(
            Object.entries(wrapped).map(([key, value]) => [key, value.repo]),
        ) as unknown as MyShareDependencies;
        await new GetMyShare(deps).execute({ context: context(w, w.ana), groupId: w.group.id });
        await new GetMyShareDetail(deps).execute({
            context: context(w, w.ana),
            groupId: w.group.id,
            filters: {},
            query: { page: 1, limit: 10 },
        });
        const called = Object.values(wrapped).flatMap((entry) => Object.keys(entry.calls));
        assert.ok(called.length > 0);
        assert.deepEqual(
            called.filter((name) => /^(save|apply|lock|soft|remove|delete|insert|update|record)/.test(name)),
            [],
        );
    });
});

void test("R13: a global admin who is not a member gets 403 not_owner_or_member; a member admin reads their own share", async () => {
    await withMyShareWorld(async (w) => {
        await w.designScenario();
        const deps = dependencies(w);
        await assert.rejects(
            new GetMyShare(deps).execute({
                context: context(w, w.admin, UserRole.HOUSEHOLD_ADMIN),
                groupId: w.group.id,
            }),
            (error: unknown) => error instanceof ForbiddenError && error.reason === "not_owner_or_member",
        );
        await assert.rejects(
            new GetMyShareDetail(deps).execute({
                context: context(w, w.admin, UserRole.HOUSEHOLD_ADMIN),
                groupId: w.group.id,
                filters: {},
                query: { page: 1, limit: 10 },
            }),
            ForbiddenError,
        );
        await assert.rejects(
            new GetMyShare(deps).execute({ context: context(w, w.ajeno), groupId: w.group.id }),
            ForbiddenError,
        );
        await assert.rejects(
            new GetMyShare(deps).execute({
                context: context(w, w.ana),
                groupId: "99999999-9999-4999-8999-999999999999",
            }),
            ForbiddenError,
        );
        const own = await new GetMyShare(deps).execute({
            context: context(w, w.ana, UserRole.HOUSEHOLD_ADMIN),
            groupId: w.group.id,
        });
        assert.equal(own.userId, w.ana.user.id);
    });
});

void test("R13: a deleted household is 404 for a member", async () => {
    await withMyShareWorld(async (w) => {
        const deleted = await w.app.call("DELETE", `/api/v1/grupohogares/${w.group.id}`, w.ana);
        assert.equal(deleted.status, 204);
        await assert.rejects(
            new GetMyShare(dependencies(w)).execute({ context: context(w, w.ana), groupId: w.group.id }),
            NotFoundError,
        );
    });
});

void test("R5, R14, R17: detail filters combine, total counts the filtered lines and pages are stable", async () => {
    await withMyShareWorld(async (w) => {
        const dates = ["2026-11-01T10:00:00.000Z", "2026-11-02T10:00:00.000Z", "2026-11-03T10:00:00.000Z"];
        for (const [index, date] of dates.entries()) {
            await w.expense(
                w.ana,
                [
                    [w.beto, 100 * (index + 1)],
                    [w.carla, 50 * (index + 1)],
                ],
                { date },
            );
        }
        await w.expense(w.beto, [[w.ana, 700]], { date: "2026-11-02T12:00:00.000Z" });
        const detail = new GetMyShareDetail(dependencies(w));
        const run = (filters: Parameters<GetMyShareDetail["execute"]>[0]["filters"], page = 1, limit = 50) =>
            detail.execute({ context: context(w, w.ana), groupId: w.group.id, filters, query: { page, limit } });

        const all = await run({});
        assert.equal(all.total, 7);
        const times = all.items.map((line) => line.date.getTime());
        assert.deepEqual(
            times,
            [...times].sort((a, b) => b - a),
        );
        assert.equal((await run({ direction: "i_owe" })).total, 1);
        assert.equal((await run({ counterpartyId: w.beto.user.id.toUpperCase() })).total, 4);
        assert.equal((await run({ counterpartyId: w.beto.user.id, direction: "owed_to_me" })).total, 3);
        assert.equal((await run({ from: new Date(dates[1]), to: new Date("2026-11-02T10:00:00.000Z") })).total, 2);
        assert.equal((await run({ origin: "LOAN" })).total, 0);
        assert.equal((await run({ type: "expense", origin: "EXPENSE", direction: "owed_to_me" })).total, 6);

        const first = await run({}, 1, 3);
        const second = await run({}, 2, 3);
        const third = await run({}, 3, 3);
        const refs = [...first.items, ...second.items, ...third.items].map(
            (line) => `${line.refId}|${line.counterpartyUserId}`,
        );
        assert.equal(new Set(refs).size, 7);
        assert.deepEqual(
            refs,
            all.items.map((line) => `${line.refId}|${line.counterpartyUserId}`),
        );
        assert.equal(first.total, 7);
        assert.equal(third.items.length, 1);
    });
});

void test("R14: a counterpartyId that is not a member returns an empty page without revealing anything", async () => {
    await withMyShareWorld(async (w) => {
        await w.designScenario();
        const page = await new GetMyShareDetail(dependencies(w)).execute({
            context: context(w, w.ana),
            groupId: w.group.id,
            filters: { counterpartyId: w.ajeno.user.id },
            query: { page: 1, limit: 10 },
        });
        assert.deepEqual([page.items, page.total], [[], 0]);
    });
});
