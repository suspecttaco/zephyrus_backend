import { test } from "node:test";
import assert from "node:assert/strict";
import { createCardCutoffReminderHandler } from "../src/application/use-cases/notifications/process-card-cutoff-reminder.js";
import { CARD_CUTOFF_JOB } from "../src/application/card-cutoff-job.js";
import type { JobContext } from "../src/application/job-queue.js";
import type { Body } from "./support/entities-support.js";
import type { CardPaymentWorld } from "./support/card-payment-http.js";
import { withCardPaymentWorld } from "./support/card-payment-http.js";
import { fixedTimeZoneResolver } from "../src/application/time-zone-resolver.js";

const CLOCK = { now: () => new Date("2026-11-24T18:00:00Z") };

async function cardWithDebt(world: CardPaymentWorld, debitInCents: number) {
    const card = await world.card(world.ana, 0);
    const debit = await world.debit(world.ana, 500_000);
    const spend = await world.app.call("POST", `/api/v1/cuentas/${card.id}/movimientos`, world.ana, {
        type: "EXPENSE",
        amountInCents: debitInCents,
        category: "GROCERIES",
        description: "super",
        date: "2026-11-02T12:00:00Z",
    });
    assert.equal(spend.status, 201);
    return { card, debit };
}

const monthly = async (world: CardPaymentWorld, query = "mes=2026-11"): Promise<Body> => {
    const reply = await world.app.call("GET", `/api/v1/reportes/mensual?${query}`, world.ana);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body.data as Body;
};

void test("R9: el pago cuenta solo en cardPayments del mes de su fecha y no como ingreso ni gasto", async () => {
    await withCardPaymentWorld(async (world) => {
        const { card, debit } = await cardWithDebt(world, 25_000);
        const before = await monthly(world);
        assert.equal(before.totalExpensesInCents, 25_000);

        for (const [amount, date] of [
            [10_000, "2026-11-10T12:00:00Z"],
            [5_000, "2026-12-02T12:00:00Z"],
        ] as const) {
            const reply = await world.pay(world.ana, card.id, {
                sourceAccountId: debit.id,
                amountInCents: amount,
                date,
            });
            assert.equal(reply.status, 201);
        }

        const after = await monthly(world);
        for (const key of ["totalIncomeInCents", "totalExpensesInCents", "netInCents", "byCategory"]) {
            assert.deepEqual(after[key], before[key], key);
        }
        assert.deepEqual(after.cardPayments, {
            totalInCents: 10_000,
            payments: [{ accountId: card.id, name: "Visa", totalInCents: 10_000, count: 1 }],
        });
        const [row] = (after.cards as Body[]).filter((candidate) => candidate.accountId === card.id);
        assert.deepEqual([row.chargesInCents, row.paymentsInCents, row.balanceInCents], [25_000, 10_000, 10_000]);
        const december = await monthly(world, "mes=2026-12");
        assert.equal((december.cardPayments as Body).totalInCents, 5_000);
        assert.equal(december.totalExpensesInCents, 0);
    }, CLOCK);
});

void test("R9: resumen, cortes, balance personal y la cuenta reflejan el saldo nuevo", async () => {
    await withCardPaymentWorld(async (world, app) => {
        const { card, debit } = await cardWithDebt(world, 25_000);
        const group = await app.seedGroup(world.ana.user);
        const creditUsed = async () => {
            const reply = await app.call("GET", `/api/v1/reportes/balance?grupo=${group.id}`, world.ana);
            assert.equal(reply.status, 200);
            return ((reply.body.data as Body).personal as Body).creditUsedInCents;
        };
        assert.equal(await creditUsed(), 25_000);

        const reply = await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 10_000 });
        assert.equal(reply.status, 201);

        assert.equal(await creditUsed(), 15_000);
        const summary = (await app.call("GET", `/api/v1/cuentas/${card.id}/resumen`, world.ana)).body;
        assert.deepEqual(
            [summary.balanceInCents, summary.totalDebtInCents, summary.availableCreditInCents],
            [15_000, 15_000, 985_000],
        );
        const cutoffs = (await app.call("GET", "/api/v1/cuentas/cortes", world.ana)).body as unknown as Body[];
        const cutoff = cutoffs.find((row) => row.accountId === card.id);
        assert.deepEqual([cutoff?.balanceInCents, cutoff?.availableCreditInCents], [15_000, 985_000]);
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 15_000);
    }, CLOCK);
});

void test("R9: el aviso de corte ya emitido no se retira y el pago total evita el siguiente", async () => {
    await withCardPaymentWorld(async (world, app) => {
        const { card, debit } = await cardWithDebt(world, 25_000);
        const job = (cutOffDate: string): JobContext => ({
            id: "job",
            name: CARD_CUTOFF_JOB,
            data: { accountId: card.id, cutOffDate },
            attempt: 1,
            maxAttempts: 3,
            enqueuedAt: new Date(),
        });
        const handler = (now: string) =>
            createCardCutoffReminderHandler({
                zones: fixedTimeZoneResolver(),
                accounts: app.repos.accountRepository,
                preferences: app.repos.userPreferencesRepository,
                purchases: app.repos.installmentPurchaseRepository,
                notifications: app.repos.notificationRepository,
                now: () => new Date(now),
            });
        const inbox = async () =>
            (await app.repos.notificationRepository.search({ userId: world.ana.user.id, page: 1, limit: 50 })).items;

        await handler("2026-12-12T18:00:00Z")(job("2026-12-15"));
        assert.deepEqual(
            (await inbox()).map((notification) => notification.amountInCents),
            [25_000],
        );

        const reply = await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 25_000 });
        assert.equal(reply.status, 201);
        await handler("2027-01-12T18:00:00Z")(job("2027-01-15"));
        assert.equal((await inbox()).length, 1);
    });
});
