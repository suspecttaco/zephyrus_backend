import { expenseDeltas, mergeDeltas, negateDeltas, pairOf } from "../domain/cross-balance-deltas.js";
import type { ExpenseShare } from "../domain/cross-balance-deltas.js";
import type { Expense } from "../domain/entities/expense.js";
import type { Loan } from "../domain/entities/loan.js";
import type { ICrossBalanceRepository } from "../domain/repositories/cross-balance-repository.js";
import { DebtAlreadySettledError, NoBalanceToSettleError, SettlementExceedsDebtError } from "../domain/errors.js";
import { Money } from "../domain/value-objects/money.js";

type PaidExpense = Pick<Expense, "groupId" | "paidBy">;
type LoanParties = Pick<Loan, "groupId" | "lenderId" | "borrowerId">;

export class CrossBalanceLedger {
    constructor(private readonly balances: ICrossBalanceRepository) {}

    lock(groupId: string): Promise<void> {
        return this.balances.lockGroup(groupId);
    }

    record(expense: PaidExpense, shares: readonly ExpenseShare[]): Promise<void> {
        return this.balances.applyDeltas(expense.groupId, expenseDeltas(expense.paidBy, shares));
    }

    reverse(expense: PaidExpense, shares: readonly ExpenseShare[]): Promise<void> {
        return this.balances.applyDeltas(expense.groupId, negateDeltas(expenseDeltas(expense.paidBy, shares)));
    }

    replace(expense: PaidExpense, previous: readonly ExpenseShare[], next: readonly ExpenseShare[]): Promise<void> {
        return this.balances.applyDeltas(
            expense.groupId,
            mergeDeltas(negateDeltas(expenseDeltas(expense.paidBy, previous)), expenseDeltas(expense.paidBy, next)),
        );
    }

    adjustShare(expense: PaidExpense, userId: string, previousInCents: number, nextInCents: number): Promise<void> {
        return this.replace(
            expense,
            [{ userId, amount: Money.fromCents(previousInCents) }],
            [{ userId, amount: Money.fromCents(nextInCents) }],
        );
    }

    // El deudor pasa a deber al acreedor, igual que un gasto pagado por el acreedor.
    recordDebt(groupId: string, debtorId: string, creditorId: string, amount: Money): Promise<void> {
        return this.balances.applyDeltas(groupId, [pairOf(debtorId, creditorId, amount)]);
    }

    // Sirve al cobro (monto cobrado) y a la anulación (todo el monto): ambos reducen la misma deuda.
    reverseDebt(groupId: string, debtorId: string, creditorId: string, amount: Money): Promise<void> {
        return this.balances.applyDeltas(groupId, negateDeltas([pairOf(debtorId, creditorId, amount)]));
    }

    recordLoan(loan: LoanParties, amount: Money): Promise<void> {
        return this.recordDebt(loan.groupId, loan.borrowerId, loan.lenderId, amount);
    }

    // Sirve al abono (monto abonado) y a la liquidación (remanente): ambos reducen la misma deuda.
    reverseLoan(loan: LoanParties, amount: Money): Promise<void> {
        return this.reverseDebt(loan.groupId, loan.borrowerId, loan.lenderId, amount);
    }

    // Solo admite un monto que quepa en lo que el deudor debe hoy al acreedor. Exige lock(groupId) previo.
    async assertOutstanding(groupId: string, debtorId: string, creditorId: string, amount: Money): Promise<Money> {
        const debtor = debtorId.toLowerCase();
        const rows = await this.balances.findPairsForUpdate(groupId, [pairOf(debtor, creditorId, Money.zero())]);
        const row = rows.at(0);
        if (row === undefined) throw new NoBalanceToSettleError("there is no balance to settle between these users");
        if (row.isSettled()) throw new DebtAlreadySettledError("the debt is already settled");
        const debt = row.debt();
        if (debt?.debtorId !== debtor) {
            throw new NoBalanceToSettleError("there is no balance to settle between these users");
        }
        if (amount.isGreaterThan(debt.amount)) {
            throw new SettlementExceedsDebtError("the amount exceeds the outstanding debt");
        }
        return debt.amount;
    }

    // Exige lock(groupId) previo: la lectura bloqueada del par y el descuento solo son atómicos con el grupo tomado.
    async settle(groupId: string, debtorId: string, creditorId: string, amount: Money): Promise<Money> {
        const owed = await this.assertOutstanding(groupId, debtorId, creditorId, amount);
        await this.balances.applyDeltas(groupId, negateDeltas([pairOf(debtorId.toLowerCase(), creditorId, amount)]));
        return owed.subtract(amount);
    }
}
