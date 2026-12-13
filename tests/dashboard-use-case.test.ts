import { test } from "node:test";
import assert from "node:assert/strict";
import type { CrossBalance } from "../src/domain/entities/cross-balance.js";
import { DASHBOARD_NOW, withDashboardWorld } from "./support/dashboard-world.js";
import { contextOf, dashboardUseCase } from "./support/dashboard-use-case.js";

const WRITE_VERB = /^(save|delete|lock|apply|insert|update|remove|add|create|reserve|enqueue|publish|record)/i;

void test("R16: the use case never writes, locks or emits: every repository call is a read", async () => {
    await withDashboardWorld(async (w) => {
        await w.designExample();
        const { useCase, calls } = dashboardUseCase(w.repos, DASHBOARD_NOW);
        const summary = await useCase.execute({ context: contextOf(w.ana.user.id), recentLimit: 10, upcomingDays: 30 });
        assert.equal(summary.reconciled, true);
        const called = Object.entries(calls).flatMap(([repo, methods]) =>
            Object.keys(methods).map((method) => `${repo}.${method}`),
        );
        assert.ok(called.length > 10, "the use case reads from many repositories");
        assert.deepEqual(
            called.filter((name) => WRITE_VERB.test(name.split(".")[1])),
            [],
        );
        const before = (await w.repos.eventRepository.readAfter(0, 100_000)).length;
        const again = await dashboardUseCase(w.repos, DASHBOARD_NOW).useCase.execute({
            context: contextOf(w.ana.user.id),
            recentLimit: 10,
            upcomingDays: 30,
        });
        assert.equal((await w.repos.eventRepository.readAfter(0, 100_000)).length, before);
        assert.equal(again.netInCents, summary.netInCents);
    });
});

void test("R16: reconciled is false when a household does not match its live balances after the retries", async () => {
    await withDashboardWorld(async (w) => {
        await w.designExample();
        const real = w.repos.crossBalanceRepository;
        const empty = Object.assign(Object.create(real) as typeof real, {
            findByGroup: (): Promise<CrossBalance[]> => Promise.resolve([]),
        });
        const { useCase } = dashboardUseCase(w.repos, DASHBOARD_NOW, { crossBalanceRepository: empty });
        const summary = await useCase.execute({ context: contextOf(w.ana.user.id), recentLimit: 10, upcomingDays: 30 });
        assert.equal(summary.reconciled, false);
        assert.equal(summary.owes.households.length, 1);
    });
});
