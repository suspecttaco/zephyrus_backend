import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { restateInstallments } from "../src/domain/installment-restatement.js";
import { Account } from "../src/domain/entities/account.js";
import { AccountType } from "../src/domain/enums.js";
import { CreditLimitExceededError } from "../src/domain/errors.js";
import { Money } from "../src/domain/value-objects/money.js";

void test("N102 R3, R9-R12: el cuadre se cumple en todas las combinaciones de total, meses, cargos y adelantos", () => {
    let applied = 0;
    let rejected = 0;
    for (const total of [1, 7, 99, 100, 1_000, 6_001, 12_000]) {
        for (const installments of [1, 2, 3, 6, 7, 12, 120]) {
            for (const charged of [0, 1, 2, 5, 11]) {
                for (const advanced of [0, 1, 99, 500, 1_000, 5_999, 13_000]) {
                    const tag = `T=${String(total)} n=${String(installments)} q=${String(charged)} F=${String(advanced)}`;
                    const monthly = Math.ceil(total / installments);
                    const outcome = restateInstallments({
                        totalInCents: total,
                        installments,
                        charged,
                        advancedInCents: advanced,
                    });
                    if ("minimumTotalInCents" in outcome) {
                        rejected += 1;
                        const at = (totalInCents: number) =>
                            restateInstallments({ totalInCents, installments, charged, advancedInCents: advanced });
                        assert.ok(!("minimumTotalInCents" in at(outcome.minimumTotalInCents)), `${tag} minimo valido`);
                        assert.ok("minimumTotalInCents" in at(outcome.minimumTotalInCents - 1), `${tag} es el minimo`);
                        continue;
                    }
                    applied += 1;
                    const kept = Math.min(charged, installments);
                    const spent = outcome.chargeAmounts.reduce((sum, cents) => sum + cents, 0) + advanced;
                    const covered = monthly * (kept + outcome.advancedInstallments) + outcome.partialPaidInCents;
                    assert.equal(outcome.monthlyPaymentInCents, monthly, tag);
                    assert.equal(outcome.chargeAmounts.length, kept, tag);
                    assert.equal(outcome.removedCount, charged - kept, tag);
                    assert.equal(spent, covered, `${tag} R10`);
                    assert.ok(
                        outcome.chargeAmounts.every((cents) => cents >= 1 && cents <= monthly),
                        tag,
                    );
                    assert.ok(outcome.partialPaidInCents >= 0 && outcome.partialPaidInCents < monthly, tag);
                    const remaining = installments - kept - outcome.advancedInstallments;
                    assert.ok(remaining >= 0, tag);
                    assert.equal(remaining === 0, advanced + kept * monthly >= monthly * installments, tag);
                }
            }
        }
    }
    assert.ok(applied > 500 && rejected > 100);
});

void test("N102 R14: reexpresar solo exige cupo cuando sube lo comprometido", () => {
    const card = () => {
        const account = Account.create({
            id: randomUUID(),
            userId: randomUUID(),
            name: "Tarjeta",
            type: AccountType.CREDIT,
            creditLimitInCents: 10_000,
        });
        account.reserveCredit(Money.fromCents(10_000));
        account.chargeReservedInstallment(Money.fromCents(4_000));
        return account;
    };
    const state = (account: Account) => [
        account.currentBalance.amountInCents,
        account.installmentReserved.amountInCents,
    ];
    const over = card();
    assert.throws(
        () => {
            over.restateInstallments({ chargedDeltaInCents: 1, reservedDeltaInCents: 0 });
        },
        (error) => error instanceof CreditLimitExceededError && error.availableInCents === 0,
    );
    assert.deepEqual(state(over), [4_000, 6_000]);
    over.restateInstallments({ chargedDeltaInCents: 2_000, reservedDeltaInCents: -2_000 });
    assert.deepEqual(state(over), [6_000, 4_000]);
    over.restateInstallments({ chargedDeltaInCents: -9_000, reservedDeltaInCents: 1_000 });
    assert.deepEqual(state(over), [-3_000, 5_000]);
    assert.throws(() => {
        over.restateInstallments({ chargedDeltaInCents: 0, reservedDeltaInCents: -5_001 });
    });
});
