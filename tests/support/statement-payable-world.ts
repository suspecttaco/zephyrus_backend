import { randomUUID } from "node:crypto";
import type { CivilDate } from "../../src/domain/civil-date.js";
import type { Account } from "../../src/domain/entities/account.js";
import type { Movement } from "../../src/domain/entities/movement.js";
import { MovementType, type PurchaseCycle } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { hasStatementCycle, type StatementCard } from "../../src/application/statement-activity.js";
import type { MemoryRepositories } from "../helpers.js";
import { seedCard, seedDebit, seedMovement } from "./statement-cycle-world.js";

export const MAZATLAN = "America/Mazatlan";
export const MEXICO_CITY = "America/Mexico_City";
// Mediodia del 20 dic 2026 en Mazatlan (UTC-7) y en Ciudad de Mexico (UTC-6).
export const DEC_20 = new Date("2026-12-20T19:00:00.000Z");

export interface PayableCard {
    cutOffDay: number;
    paymentDueDays?: number | null;
    cycle?: PurchaseCycle;
    name?: string;
}

export async function newCard(repos: MemoryRepositories, userId: string, props: PayableCard): Promise<StatementCard> {
    const account = await seedCard(repos, userId, {
        name: props.name ?? "BBVA Azul",
        cutOffDay: props.cutOffDay,
        paymentDueDays: props.paymentDueDays,
        cycle: props.cycle,
    });
    if (!hasStatementCycle(account)) throw new Error("seedCard must return a card with a cutoff day");
    return account;
}

export async function newDebit(repos: MemoryRepositories, userId: string, cents = 10_000_000): Promise<Account> {
    const debit = await seedDebit(repos, userId, "Nomina");
    debit.applyMovement(MovementType.INCOME, Money.fromCents(cents));
    await repos.accountRepository.save(debit);
    return debit;
}

// Cada ayudante deja el saldo de la tarjeta coherente con el movimiento que registra, como los casos de uso.
export async function charge(
    repos: MemoryRepositories,
    card: Account,
    cents: number,
    date: string,
    extra: { postedDate?: CivilDate; installmentPurchaseId?: string; description?: string } = {},
): Promise<Movement> {
    card.applyMovement(MovementType.EXPENSE, Money.fromCents(cents));
    await repos.accountRepository.save(card);
    return seedMovement(repos, { accountId: card.id, cents, date, ...extra });
}

export async function pay(
    repos: MemoryRepositories,
    debit: Account,
    card: Account,
    cents: number,
    date: string,
): Promise<Movement> {
    debit.transferOut(Money.fromCents(cents));
    card.payCard(Money.fromCents(cents));
    await repos.accountRepository.save(debit);
    await repos.accountRepository.save(card);
    return seedMovement(repos, {
        accountId: debit.id,
        destinationAccountId: card.id,
        type: MovementType.TRANSFER,
        cents,
        date,
        description: "Pago de tarjeta",
    });
}

export async function refund(repos: MemoryRepositories, card: Account, cents: number, date: string): Promise<Movement> {
    card.applyMovement(MovementType.INCOME, Money.fromCents(cents));
    await repos.accountRepository.save(card);
    return seedMovement(repos, {
        accountId: card.id,
        type: MovementType.INCOME,
        cents,
        date,
        description: "Reembolso: compra",
    });
}

export async function initialDebt(repos: MemoryRepositories, card: Account, cents: number): Promise<void> {
    card.applyMovement(MovementType.EXPENSE, Money.fromCents(cents));
    await repos.accountRepository.save(card);
}

export const newId = (): string => randomUUID();
