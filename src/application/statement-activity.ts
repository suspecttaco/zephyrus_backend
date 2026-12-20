import type { Account } from "../domain/entities/account.js";
import type { Movement } from "../domain/entities/movement.js";
import { AccountType, MovementType } from "../domain/enums.js";
import type { CivilDate } from "../domain/civil-date.js";
import { addDays } from "../domain/civil-date.js";
import type { IMovementRepository } from "../domain/repositories/movement-repository.js";
import { compareCivil } from "../domain/recurring-schedule.js";
import { cycleRange, type CycleAccount } from "../domain/statement-cycle.js";
import { statementCutOffFor } from "../domain/statement-cutoff.js";
import { closedStatementOf } from "../domain/statement-payable.js";
import { startOfCivilDay } from "./month-range.js";
import { MAX_POSTING_DELAY_DAYS } from "./posting-info.js";
import { safeSum } from "./safe-sum.js";
import { cycleOfMovement } from "./statement-cycle.js";

export const MAX_STATEMENT_MOVEMENTS = 10_000;

// El esquema HTTP acepta fechas hasta el año 9999, así que ningún movimiento registrable queda fuera de la franja.
const LAST_REGISTRABLE_INSTANT = new Date("9999-12-31T23:59:59.999Z");

export type CardMovementClass = "CHARGE" | "PAYMENT" | "OTHER_CREDIT";

export interface StatementActivity {
    chargesAfterInCents: number;
    paymentsAfterInCents: number;
    otherCreditsAfterInCents: number;
}

export type StatementCard = Account & CycleAccount;

export function hasStatementCycle(account: Account): account is StatementCard {
    return account.type === AccountType.CREDIT && account.cutOffDay !== null;
}

// Una sola clasificación para los ciclos y el estado: todo pago o abono se registra como TRANSFER hacia la tarjeta;
// un INCOME (reembolso incluido) es otro crédito y no cuenta como pago.
export function classifyCardMovement(
    cardId: string,
    movement: Pick<Movement, "type" | "accountId" | "destinationAccountId">,
): CardMovementClass | null {
    if (movement.type === MovementType.EXPENSE) return "CHARGE";
    if (movement.type === MovementType.INCOME) return "OTHER_CREDIT";
    if (movement.accountId === cardId) return "CHARGE";
    if (movement.destinationAccountId === cardId) return "PAYMENT";
    return null;
}

function bandStart(card: StatementCard, today: CivilDate, zone: string): Date {
    const current = statementCutOffFor(card, today);
    if (current === null) throw new Error("a card with cutOffDay always has a statement cycle");
    const start = cycleRange(card, current.cutOffDate).start;
    return startOfCivilDay(addDays(start, -MAX_POSTING_DELAY_DAYS), zone);
}

function activityOf(
    card: StatementCard,
    band: readonly Movement[],
    closedCutOff: CivilDate,
    zone: string,
): StatementActivity {
    const charges: number[] = [];
    const payments: number[] = [];
    const others: number[] = [];
    for (const movement of band) {
        if (movement.accountId !== card.id && movement.destinationAccountId !== card.id) continue;
        const kind = classifyCardMovement(card.id, movement);
        if (kind === null) continue;
        if (compareCivil(cycleOfMovement(card, movement, zone), closedCutOff) <= 0) continue;
        const cents = movement.amount.amountInCents;
        if (kind === "CHARGE") charges.push(cents);
        else if (kind === "PAYMENT") payments.push(cents);
        else others.push(cents);
    }
    return {
        chargesAfterInCents: safeSum(charges),
        paymentsAfterInCents: safeSum(payments),
        otherCreditsAfterInCents: safeSum(others),
    };
}

// Una sola lectura para todas las tarjetas; null si la franja desborda el tope, para no fallar el tablero.
export async function loadStatementActivity(
    movementRepository: Pick<IMovementRepository, "findByAccountsInBand">,
    cards: readonly StatementCard[],
    today: CivilDate,
    zone: string,
    limit: number = MAX_STATEMENT_MOVEMENTS,
): Promise<Map<string, StatementActivity> | null> {
    if (cards.length === 0) return new Map();
    const from = new Date(Math.min(...cards.map((card) => bandStart(card, today, zone).getTime())));
    const band = await movementRepository.findByAccountsInBand(
        cards.map((card) => card.id),
        from,
        LAST_REGISTRABLE_INSTANT,
        limit + 1,
    );
    if (band.length > limit) return null;
    return new Map(
        cards.map((card) => [card.id, activityOf(card, band, closedStatementOf(card, today).cutOffDate, zone)]),
    );
}
