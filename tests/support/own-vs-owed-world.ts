import { randomUUID } from "node:crypto";
import type { Account } from "../../src/domain/entities/account.js";
import { PersonalDebt } from "../../src/domain/entities/personal-debt.js";
import type { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { MovementType, PersonalDebtCancelReason, PersonalDebtOrigin } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import type { MemoryRepositories } from "../helpers.js";
import type { Actor, Body, EntitiesApp } from "./entities-support.js";
import { CYCLE_NOW, seedCard, seedInstallments, seedMovement } from "./statement-cycle-world.js";

export { CYCLE_NOW };

export interface DebtSeed {
    creditorUserId: string;
    accountId: string;
    amountInCents: number;
    movementId?: string;
    purchase?: { id: string; count: number; charged: number; advanced?: number };
    cashLoan?: boolean;
    collectedInCents?: number;
    cancelled?: boolean;
}

export async function seedDebt(repos: MemoryRepositories, seed: DebtSeed): Promise<PersonalDebt> {
    const origin = seed.purchase
        ? PersonalDebtOrigin.INSTALLMENT_PURCHASE
        : seed.cashLoan
          ? PersonalDebtOrigin.CASH_LOAN
          : PersonalDebtOrigin.MOVEMENT;
    let debt = PersonalDebt.create({
        id: randomUUID(),
        creditorUserId: seed.creditorUserId,
        contactId: randomUUID(),
        concept: "Deuda",
        amountInCents: seed.amountInCents,
        origin,
        movementId: seed.purchase ? null : (seed.movementId ?? randomUUID()),
        purchaseId: seed.purchase?.id ?? null,
        creditorAccountId: seed.accountId,
        date: CYCLE_NOW,
        installmentCount: seed.purchase?.count ?? null,
        chargedInstallments: seed.purchase?.charged ?? null,
        advancedInstallments: seed.purchase?.advanced ?? null,
        now: CYCLE_NOW,
    });
    if (seed.collectedInCents) debt = debt.applyCollection(seed.collectedInCents, CYCLE_NOW);
    if (seed.cancelled) debt = debt.cancel(PersonalDebtCancelReason.CREDITOR, CYCLE_NOW);
    await repos.personalDebtRepository.save(debt);
    return debt;
}

export async function collect(repos: MemoryRepositories, debt: PersonalDebt, cents: number): Promise<PersonalDebt> {
    const next = debt.applyCollection(cents, CYCLE_NOW);
    await repos.personalDebtRepository.save(next);
    return next;
}

export interface OweWorld {
    card: Account;
    purchase: InstallmentPurchase;
    dinnerId: string;
    chargedInstallmentId: string;
    ana: PersonalDebt;
    carlos: PersonalDebt;
}

// Tarjeta con corte el 15 y reloj del 12 dic 2026: ciclo en curso 15 nov-14 dic. Compra de 6 mensualidades de 40000 con
// 2 cargadas: la 2 ya es un movimiento real del ciclo en curso y la 3 se proyecta (15 dic). Saldo 350000 y reserva 160000.
export async function oweWorld(repos: MemoryRepositories, userId: string, name = "Azul"): Promise<OweWorld> {
    const card = await seedCard(repos, userId, { name });
    const purchase = await seedInstallments(repos, card, {
        total: 6,
        charged: 2,
        monthly: 40_000,
        today: { year: 2026, month: 10, day: 1 },
    });
    card.applyMovement(MovementType.EXPENSE, Money.fromCents(350_000));
    card.reserveCredit(purchase.remainingDebt);
    await repos.accountRepository.save(card);
    const dinner = await seedMovement(repos, {
        accountId: card.id,
        cents: 100_000,
        date: "2026-12-01T18:00:00.000Z",
        description: "Cena",
    });
    const charged = await seedMovement(repos, {
        accountId: card.id,
        cents: 40_000,
        date: "2026-11-20T18:00:00.000Z",
        installmentPurchaseId: purchase.id,
        installmentNumber: 2,
        description: "Laptop 2/6",
    });
    const ana = await seedDebt(repos, {
        creditorUserId: userId,
        accountId: card.id,
        amountInCents: 100_000,
        movementId: dinner.id,
    });
    const carlos = await seedDebt(repos, {
        creditorUserId: userId,
        accountId: card.id,
        amountInCents: 120_000,
        purchase: { id: purchase.id, count: 6, charged: 2 },
    });
    return { card, purchase, dinnerId: dinner.id, chargedInstallmentId: charged.id, ana, carlos };
}

export const accountPath = (id: string, tail: string): string => `/api/v1/cuentas/${id}/${tail}`;

export async function read(app: EntitiesApp, who: Actor, path: string): Promise<Body> {
    const reply = await app.call("GET", path, who);
    if (reply.status !== 200) throw new Error(`${path} -> ${String(reply.status)} ${JSON.stringify(reply.body)}`);
    return reply.body;
}
