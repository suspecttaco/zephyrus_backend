import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole } from "../src/domain/enums.js";
import { DASHBOARD_NOW, withDashboardWorld } from "./support/dashboard-world.js";
import type { DashboardWorld } from "./support/dashboard-world.js";
import { contextOf, dashboardUseCase } from "./support/dashboard-use-case.js";
import { seedInstallments, seedMovement, seedRecurring } from "./support/statement-cycle-world.js";

interface Population {
    accounts: number;
    purchases: number;
    recurring: number;
    movements: number;
}

async function populate(w: DashboardWorld, size: Population): Promise<void> {
    const debit = await w.debit(w.ana, 100_000);
    for (let index = 1; index < size.accounts; index += 1) await w.debit(w.ana, 1_000, `Cuenta ${String(index)}`);
    const card = await w.card(w.ana, { name: "Azul", debtInCents: 10_000 });
    for (let index = 0; index < size.purchases; index += 1) {
        await seedInstallments(w.repos, card, {
            total: 6,
            charged: 2,
            today: { year: 2026, month: 10, day: 1 },
            description: `Compra ${String(index)}`,
        });
    }
    for (let index = 0; index < size.recurring; index += 1) {
        await seedRecurring(w.repos, {
            userId: w.ana.user.id,
            accountId: debit.id,
            payDay: 20,
            name: `Pago ${String(index)}`,
        });
    }
    for (let index = 0; index < size.movements; index += 1) {
        await seedMovement(w.repos, { accountId: debit.id, date: "2026-12-05T18:00:00.000Z" });
    }
}

async function readsFor(size: Population, households: boolean): Promise<Record<string, number>> {
    let flat: Record<string, number> = {};
    await withDashboardWorld(async (w) => {
        await populate(w, size);
        if (households)
            await w.expense(w.ana, [
                [w.beto, 500],
                [w.ana, 500],
            ]);
        const { useCase, calls } = dashboardUseCase(w.repos, DASHBOARD_NOW);
        await useCase.execute({ context: contextOf(w.ana.user.id), recentLimit: 10, upcomingDays: 30 });
        flat = Object.fromEntries(
            Object.entries(calls).flatMap(([repo, methods]) =>
                Object.entries(methods).map(([method, count]) => [`${repo}.${method}`, count]),
            ),
        );
    });
    return flat;
}

void test("R17: reads are constant in accounts, purchases, recurring payments and movements", async () => {
    const small = await readsFor({ accounts: 1, purchases: 1, recurring: 1, movements: 1 }, false);
    const large = await readsFor({ accounts: 30, purchases: 20, recurring: 20, movements: 60 }, false);
    assert.deepEqual(large, small);
    assert.equal(small["movementRepository.searchByAccounts"], 2);
    assert.equal(small["movementRepository.totals"], 1);
    assert.equal(small["movementRepository.findByAccountsInBand"], 1);
    assert.equal(small["recurringPaymentRepository.findAllByUser"], 1);
    assert.equal(small["recurringPaymentRepository.findConfirmedOccurrences"], 1);
    assert.equal(small["installmentPurchaseRepository.findActiveByAccounts"], 2);
});

void test("R17: household reads grow only with the number of households", async () => {
    const one = await readsFor({ accounts: 1, purchases: 0, recurring: 0, movements: 0 }, true);
    assert.equal(one["crossBalanceRepository.findByGroup"], 1);
    await withDashboardWorld(async (w) => {
        const second = await w.app.seedGroup(w.ana.user, [[w.beto.user, GroupRole.MEMBER]]);
        await w.expense(
            w.ana,
            [
                [w.beto, 500],
                [w.ana, 500],
            ],
            {},
            second.id,
        );
        await w.expense(w.ana, [
            [w.beto, 500],
            [w.ana, 500],
        ]);
        const { useCase, calls } = dashboardUseCase(w.repos, DASHBOARD_NOW);
        await useCase.execute({ context: contextOf(w.ana.user.id), recentLimit: 10, upcomingDays: 30 });
        assert.equal(calls.crossBalanceRepository.findByGroup, 2);
        assert.equal(calls.groupRepository.findByUser, 1);
        assert.equal(calls.groupMembershipRepository.findByUser, 1);
    });
});

void test("R11: the statement band is one read for one card and for six cards, and none without cards", async () => {
    const reads = async (cards: number): Promise<number | undefined> => {
        let count: number | undefined;
        await withDashboardWorld(async (w) => {
            for (let index = 0; index < cards; index += 1) {
                const card = await w.card(w.ana, { name: `Tarjeta ${String(index)}`, debtInCents: 1_000 });
                await seedMovement(w.repos, { accountId: card.id, date: "2026-12-05T18:00:00.000Z" });
            }
            const { useCase, calls } = dashboardUseCase(w.repos, DASHBOARD_NOW);
            await useCase.execute({ context: contextOf(w.ana.user.id), recentLimit: 10, upcomingDays: 30 });
            count = calls.movementRepository.findByAccountsInBand;
        });
        return count;
    };
    assert.equal(await reads(1), 1);
    assert.equal(await reads(6), 1);
    assert.equal(await reads(0), undefined);
});
