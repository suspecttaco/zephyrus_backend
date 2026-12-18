import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccountType } from "../src/domain/enums.js";
import { PersonalDebtCancelReason } from "../src/domain/enums.js";
import { Account } from "../src/domain/entities/account.js";
import { accountPath, collect, oweWorld, read, seedDebt } from "./support/own-vs-owed-world.js";
import { seedDebit, withCycleWorld } from "./support/statement-cycle-world.js";

const OLD_KEYS = [
    "accountId",
    "availableCreditInCents",
    "balanceInCents",
    "balanceInFavorInCents",
    "creditLimitInCents",
    "currentPaymentDueDate",
    "cutOffDay",
    "daysUntilCutOff",
    "daysUntilPaymentDue",
    "installmentDebtInCents",
    "name",
    "nextCutOffDate",
    "nextInstallmentsTotalInCents",
    "nextPaymentDueDate",
    "paymentDueDays",
    "pendingInstallments",
    "totalDebtInCents",
    "type",
];

void test("R1 R2 R3: tarjeta con deuda de gasto y de compra a plazos: por cobrar 220000 y parte propia 290000", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const world = await oweWorld(app.repos, ana.user.id);
        const body = await read(app, ana, accountPath(world.card.id, "resumen"));
        assert.deepEqual(Object.keys(body).sort(), [...OLD_KEYS, "owedToMeInCents", "ownShareInCents"].sort());
        assert.equal(body.totalDebtInCents, 510_000);
        assert.equal(body.owedToMeInCents, 220_000);
        assert.equal(body.ownShareInCents, 290_000);
        assert.equal(body.balanceInCents, 350_000);
        assert.equal(body.installmentDebtInCents, 160_000);
    });
});

void test("R1: usuario sin deudas: por cobrar 0 y en credito la parte propia es la deuda total", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const world = await oweWorld(app.repos, ana.user.id);
        for (const debt of [world.ana, world.carlos]) {
            await app.repos.personalDebtRepository.save(debt.cancel(PersonalDebtCancelReason.CREDITOR, new Date()));
        }
        const body = await read(app, ana, accountPath(world.card.id, "resumen"));
        assert.equal(body.owedToMeInCents, 0);
        assert.equal(body.totalDebtInCents, 510_000);
        assert.equal(body.ownShareInCents, 510_000);
    });
});

void test("R2 R3: debito y efectivo traen el prestamo de efectivo como por cobrar y ownShareInCents null sin tocar el saldo", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const debit = await seedDebit(app.repos, ana.user.id);
        const cash = Account.create({
            id: randomUUID(),
            userId: ana.user.id,
            name: "Efectivo",
            type: AccountType.CASH,
        });
        await app.repos.accountRepository.save(cash);
        await seedDebt(app.repos, {
            creditorUserId: ana.user.id,
            accountId: debit.id,
            amountInCents: 30_000,
            cashLoan: true,
        });
        const partial = await seedDebt(app.repos, {
            creditorUserId: ana.user.id,
            accountId: cash.id,
            amountInCents: 10_000,
            cashLoan: true,
        });
        await collect(app.repos, partial, 4_000);

        const debitBody = await read(app, ana, accountPath(debit.id, "resumen"));
        assert.deepEqual(
            [
                debitBody.owedToMeInCents,
                debitBody.ownShareInCents,
                debitBody.balanceInCents,
                debitBody.totalDebtInCents,
            ],
            [30_000, null, 0, 0],
        );
        const cashBody = await read(app, ana, accountPath(cash.id, "resumen"));
        assert.deepEqual([cashBody.owedToMeInCents, cashBody.ownShareInCents], [6_000, null]);
    });
});

void test("R2: SETTLED, CANCELLED, compra cancelada, otra cuenta, otro usuario y cobro parcial", async () => {
    await withCycleWorld(async ({ app, ana, beto }) => {
        const world = await oweWorld(app.repos, ana.user.id);
        const other = await oweWorld(app.repos, beto.user.id, "De Beto");
        const base = await read(app, ana, accountPath(world.card.id, "resumen"));
        assert.equal(base.owedToMeInCents, 220_000);

        await seedDebt(app.repos, {
            creditorUserId: ana.user.id,
            accountId: world.card.id,
            amountInCents: 5_000,
            collectedInCents: 5_000,
        });
        await seedDebt(app.repos, {
            creditorUserId: ana.user.id,
            accountId: world.card.id,
            amountInCents: 7_000,
            cancelled: true,
        });
        const debit = await seedDebit(app.repos, ana.user.id);
        await seedDebt(app.repos, {
            creditorUserId: ana.user.id,
            accountId: debit.id,
            amountInCents: 9_000,
            cashLoan: true,
        });
        await seedDebt(app.repos, { creditorUserId: beto.user.id, accountId: other.card.id, amountInCents: 1_000 });
        let same = await read(app, ana, accountPath(world.card.id, "resumen"));
        assert.equal(same.owedToMeInCents, 220_000);

        await collect(app.repos, world.ana, 40_000);
        same = await read(app, ana, accountPath(world.card.id, "resumen"));
        assert.deepEqual([same.owedToMeInCents, same.ownShareInCents], [180_000, 330_000]);

        const cancelled = world.carlos.cancel(PersonalDebtCancelReason.PURCHASE_CANCELLED, new Date());
        await app.repos.personalDebtRepository.save(cancelled);
        same = await read(app, ana, accountPath(world.card.id, "resumen"));
        assert.deepEqual([same.owedToMeInCents, same.ownShareInCents], [60_000, 450_000]);
    });
});

void test("R3: por cobrar mayor que la deuda de la tarjeta deja la parte propia en 0", async () => {
    await withCycleWorld(async ({ app, ana }) => {
        const world = await oweWorld(app.repos, ana.user.id);
        await seedDebt(app.repos, { creditorUserId: ana.user.id, accountId: world.card.id, amountInCents: 600_000 });
        const body = await read(app, ana, accountPath(world.card.id, "resumen"));
        assert.deepEqual([body.owedToMeInCents, body.ownShareInCents, body.totalDebtInCents], [820_000, 0, 510_000]);
    });
});
