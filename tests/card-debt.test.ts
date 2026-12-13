import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Account } from "../src/domain/entities/account.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { AccountType, MovementType, PurchaseCycle } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import { cardDebtOf } from "../src/application/card-debt.js";

const account = (type: AccountType) =>
    Account.create({
        id: randomUUID(),
        userId: randomUUID(),
        name: "Cuenta",
        type,
        ...(type === AccountType.CREDIT ? { creditLimitInCents: 1_000_000, cutOffDay: 15 } : {}),
    });

const purchase = (accountId: string, total: number, monthly: number) =>
    InstallmentPurchase.create({
        id: randomUUID(),
        accountId,
        description: "Compra",
        totalAmountInCents: total,
        totalInstallments: total / monthly,
        monthlyPaymentInCents: monthly,
        schedule: { chargeDay: 15, today: { year: 2026, month: 10, day: 1 }, cycle: PurchaseCycle.NEXT },
    });

void test("R14: a card owes its positive balance plus the remaining installment debt", () => {
    const card = account(AccountType.CREDIT);
    card.applyMovement(MovementType.EXPENSE, Money.fromCents(30_000));
    const debt = cardDebtOf(card, [purchase(card.id, 6_000, 1_000), purchase(card.id, 2_000, 1_000)]);
    assert.deepEqual(debt, { installmentDebtInCents: 8_000, totalDebtInCents: 38_000 });
});

void test("R14: a card with balance in favor owes only its installment debt and a debit account owes nothing", () => {
    const card = account(AccountType.CREDIT);
    card.applyMovement(MovementType.INCOME, Money.fromCents(5_000));
    assert.deepEqual(cardDebtOf(card, [purchase(card.id, 3_000, 1_000)]), {
        installmentDebtInCents: 3_000,
        totalDebtInCents: 3_000,
    });
    assert.deepEqual(cardDebtOf(account(AccountType.DEBIT), []), { installmentDebtInCents: 0, totalDebtInCents: 0 });
});
