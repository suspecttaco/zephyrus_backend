import { test } from "node:test";
import assert from "node:assert/strict";
import { Money } from "../src/domain/value-objects/money.js";
import { withDashboardWorld } from "./support/dashboard-world.js";
import type { DashboardWorld } from "./support/dashboard-world.js";
import { seedCash } from "./support/card-payment-support.js";

type Row = Record<string, unknown>;

async function accountsWorld(w: DashboardWorld) {
    const debit = await w.debit(w.ana, 100_000);
    const cash = await seedCash(w.repos, w.ana.user.id, 5_000);
    const azul = await w.card(w.ana, { name: "Azul", debtInCents: 30_000 });
    await w.purchase(w.ana, azul);
    const roja = await w.card(w.ana, { name: "Roja" });
    roja.refund(Money.fromCents(5_000));
    await w.repos.accountRepository.save(roja);
    return { debit, cash, azul, roja };
}

void test("R3: debit, cash and two cards: totals, balance in favor, reserved credit, byType and sorted items", async () => {
    await withDashboardWorld(async (w) => {
        const { debit, cash, azul, roja } = await accountsWorld(w);
        const accounts = (await w.board(w.ana)).accounts as Row;
        assert.equal(accounts.assetsInCents, 105_000);
        assert.equal(accounts.creditUsedInCents, 30_000);
        assert.equal(accounts.creditBalanceInFavorInCents, 5_000);
        assert.equal(accounts.creditLimitInCents, 20_000_000);
        assert.equal(accounts.installmentDebtInCents, 160_000);
        assert.equal(accounts.availableCreditInCents, 20_000_000 - 30_000 - 160_000);
        assert.equal(accounts.netWorthInCents, 105_000 + 5_000 - 30_000);
        assert.equal(accounts.creditUtilizationPercent, 0.95);
        assert.deepEqual(accounts.byType, [
            { type: "DEBIT", count: 1, balanceInCents: 100_000 },
            { type: "CASH", count: 1, balanceInCents: 5_000 },
            { type: "CREDIT", count: 2, balanceInCents: 30_000 },
        ]);
        assert.deepEqual(
            (accounts.items as Row[]).map((item) => [item.id, item.name, item.type]),
            [
                [azul.id, "Azul", "CREDIT"],
                [debit.id, "Debito", "DEBIT"],
                [cash.id, "Efectivo", "CASH"],
                [roja.id, "Roja", "CREDIT"],
            ],
        );
        const [blue, , , red] = accounts.items as Row[];
        assert.deepEqual(
            [blue.balanceInCents, blue.creditLimitInCents, blue.usedCreditInCents, blue.availableCreditInCents],
            [30_000, 10_000_000, 30_000, 10_000_000 - 30_000 - 160_000],
        );
        assert.deepEqual(
            [red.balanceInCents, red.usedCreditInCents, red.availableCreditInCents],
            [-5_000, 0, 10_000_000],
        );
        const [, flat] = accounts.items as Row[];
        assert.deepEqual(
            [flat.creditLimitInCents, flat.usedCreditInCents, flat.availableCreditInCents],
            [null, null, null],
        );
    });
});

void test("R3: every value equals the personal block of GET /reportes/balance", async () => {
    await withDashboardWorld(async (w) => {
        await accountsWorld(w);
        const group = await w.app.seedGroup(w.ana.user);
        const report = await w.app.call("GET", `/api/v1/reportes/balance?grupo=${group.id}`, w.ana);
        assert.equal(report.status, 200);
        const personal = (report.body.data as Row).personal as Row;
        const accounts = (await w.board(w.ana)).accounts as Row;
        for (const key of [
            "assetsInCents",
            "creditUsedInCents",
            "creditBalanceInFavorInCents",
            "creditLimitInCents",
            "availableCreditInCents",
            "creditUtilizationPercent",
            "installmentDebtInCents",
            "netWorthInCents",
        ]) {
            assert.equal(accounts[key], personal[key], key);
        }
        assert.deepEqual(
            (accounts.items as Row[]).map((item) => [item.id, item.usedCreditInCents, item.availableCreditInCents]),
            (personal.accounts as Row[]).map((item) => [item.id, item.usedCreditInCents, item.availableCreditInCents]),
        );
    });
});

void test("R3: only the requester's accounts count and a user without accounts gets zeros", async () => {
    await withDashboardWorld(async (w) => {
        await accountsWorld(w);
        await w.debit(w.beto, 999_999);
        const empty = (await w.board(w.carla)).accounts as Row;
        assert.deepEqual(
            [empty.assetsInCents, empty.netWorthInCents, empty.creditUtilizationPercent, empty.byType, empty.items],
            [0, 0, null, [], []],
        );
        const beto = (await w.board(w.beto)).accounts as Row;
        assert.equal(beto.assetsInCents, 999_999);
    });
});
