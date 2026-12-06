import { randomUUID } from "node:crypto";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { Loan } from "../../../domain/entities/loan.js";
import { LoanPayment } from "../../../domain/entities/loan-payment.js";
import type { ILoanPaymentRepository } from "../../../domain/repositories/loan-payment-repository.js";
import type { ILoanRepository } from "../../../domain/repositories/loan-repository.js";
import type { Money } from "../../../domain/value-objects/money.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { loanSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";

export interface LoanPaymentFlow {
    loans: ILoanRepository;
    payments: ILoanPaymentRepository;
    ledger: CrossBalanceLedger;
    domainEvents: DomainEventRecorder;
}

// Abonar y liquidar son la misma operación contable (abonar el saldo que corresponda); solo cambia el evento.
// Debe correr bajo el bloqueo del hogar con el préstamo ya releído.
export async function payLoan(
    flow: LoanPaymentFlow,
    input: {
        context: AuthenticatedContext;
        loan: Loan;
        amount: Money;
        eventType: typeof DomainEventType.LOAN_PAYMENT_REGISTERED | typeof DomainEventType.LOAN_LIQUIDATED;
    },
): Promise<LoanPayment> {
    const { loan, amount, context } = input;
    const before = loanSnapshot(loan);
    const now = new Date();
    loan.applyPayment(amount, { userId: context.ownerUserId, at: now });
    await flow.loans.save(loan);
    const payment = LoanPayment.create({
        id: randomUUID(),
        loanId: loan.id,
        groupId: loan.groupId,
        amountInCents: amount.amountInCents,
        paidBy: context.ownerUserId.toLowerCase(),
        remainingAfterInCents: loan.remainingBalance.amountInCents,
        now,
    });
    await flow.payments.save(payment);
    await flow.ledger.reverseLoan(loan, amount);
    await flow.domainEvents.record({
        type: input.eventType,
        aggregateId: loan.id,
        groupId: loan.groupId,
        context,
        payload: {
            paymentId: payment.id,
            amountInCents: amount.amountInCents,
            ...(input.eventType === DomainEventType.LOAN_PAYMENT_REGISTERED
                ? { remainingInCents: loan.remainingBalance.amountInCents }
                : {}),
        },
        before,
        after: loanSnapshot(loan),
    });
    return payment;
}
