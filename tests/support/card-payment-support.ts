import { randomUUID } from "node:crypto";
import { Account } from "../../src/domain/entities/account.js";
import { AccountType, MovementType } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import type { createMemoryRepositories } from "../helpers.js";

type Repos = ReturnType<typeof createMemoryRepositories>;

export async function seedDebit(repos: Repos, userId: string, fundsInCents = 0, name = "Debito"): Promise<Account> {
    const account = Account.create({ id: randomUUID(), userId, name, type: AccountType.DEBIT });
    if (fundsInCents > 0) account.applyMovement(MovementType.INCOME, Money.fromCents(fundsInCents));
    await repos.accountRepository.save(account);
    return account;
}

export async function seedCash(repos: Repos, userId: string, fundsInCents = 0): Promise<Account> {
    const account = Account.create({ id: randomUUID(), userId, name: "Efectivo", type: AccountType.CASH });
    if (fundsInCents > 0) account.applyMovement(MovementType.INCOME, Money.fromCents(fundsInCents));
    await repos.accountRepository.save(account);
    return account;
}

export async function seedCard(
    repos: Repos,
    userId: string,
    options: { debtInCents?: number; limitInCents?: number; reservedInCents?: number; name?: string } = {},
): Promise<Account> {
    const limit = options.limitInCents ?? 1_000_000;
    const account = Account.create({
        id: randomUUID(),
        userId,
        name: options.name ?? "Visa",
        type: AccountType.CREDIT,
        creditLimitInCents: limit,
        cutOffDay: 15,
    });
    if (options.debtInCents) account.applyMovement(MovementType.EXPENSE, Money.fromCents(options.debtInCents));
    if (options.reservedInCents) account.reserveCredit(Money.fromCents(options.reservedInCents));
    await repos.accountRepository.save(account);
    return account;
}

export async function balanceOf(repos: Repos, accountId: string): Promise<number> {
    const account = await repos.accountRepository.findById(accountId);
    if (!account) throw new Error("account missing");
    return account.currentBalance.amountInCents;
}
