import { previousCutOffDate } from "./card-cutoff.js";
import { addDays, type CivilDate } from "./civil-date.js";
import { DomainValidationError } from "./errors.js";
import type { CycleAccount } from "./statement-cycle.js";
import { statementCutOffFor } from "./statement-cutoff.js";

export interface StatementPayableInput {
    balanceInCents: number;
    chargesAfterInCents: number;
    paymentsAfterInCents: number;
    otherCreditsAfterInCents: number;
}

export interface StatementPayable {
    statementBalanceInCents: number;
    statementPaidInCents: number;
    payableInCents: number;
    unbilledInCents: number;
}

export interface ClosedStatement {
    cutOffDate: CivilDate;
    dueDate: CivilDate | null;
}

function assertSafe(value: number, field: string): void {
    if (!Number.isSafeInteger(value)) {
        throw new DomainValidationError(`${field} must be a safe integer`);
    }
}

// El saldo vivo ya refleja todos los pagos y créditos; se reconstruye el estado restando lo cargado después del corte.
// Solo una transferencia entrante cuenta como pago: un reembolso o ingreso posterior no baja el estado, queda absorbido
// en lo no facturado, y solo lo baja el tope de la deuda cargada (no se debe más que `max(saldo, 0)`).
export function statementPayableOf(input: StatementPayableInput): StatementPayable {
    const { balanceInCents, chargesAfterInCents, paymentsAfterInCents, otherCreditsAfterInCents } = input;
    assertSafe(balanceInCents, "balanceInCents");
    assertSafe(chargesAfterInCents, "chargesAfterInCents");
    assertSafe(paymentsAfterInCents, "paymentsAfterInCents");
    assertSafe(otherCreditsAfterInCents, "otherCreditsAfterInCents");
    if (chargesAfterInCents < 0 || paymentsAfterInCents < 0 || otherCreditsAfterInCents < 0) {
        throw new DomainValidationError("statement activity cannot be negative");
    }
    const debt = Math.max(balanceInCents, 0);
    const statementBalanceInCents = Math.max(
        0,
        balanceInCents - chargesAfterInCents + paymentsAfterInCents + otherCreditsAfterInCents,
    );
    const payableInCents = Math.min(debt, Math.max(0, balanceInCents - chargesAfterInCents + otherCreditsAfterInCents));
    for (const [field, value] of [
        ["statementBalanceInCents", statementBalanceInCents],
        ["payableInCents", payableInCents],
    ] as const) {
        assertSafe(value, field);
    }
    return {
        statementBalanceInCents,
        statementPaidInCents: Math.min(paymentsAfterInCents, statementBalanceInCents),
        payableInCents,
        unbilledInCents: debt - payableInCents,
    };
}

// El estado cerrado es el corte anterior al ciclo vigente: delega en la misma regla de ciclos, así NEXT y CLOSING
// resuelven solos el día del corte.
export function closedStatementOf(account: CycleAccount, today: CivilDate): ClosedStatement {
    const current = statementCutOffFor(account, today);
    if (current === null) throw new DomainValidationError("closedStatementOf requires an account with cutOffDay");
    const cutOffDate = previousCutOffDate(account.cutOffDay, current.cutOffDate);
    return {
        cutOffDate,
        dueDate: account.paymentDueDays === null ? null : addDays(cutOffDate, account.paymentDueDays),
    };
}
