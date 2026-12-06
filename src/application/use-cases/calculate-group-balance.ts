import type { IExpenseParticipationRepository } from "../../domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../../domain/repositories/expense-repository.js";
import type { ILoanRepository } from "../../domain/repositories/loan-repository.js";
import { implicitPayerShareInCents, participationsByExpense } from "./group-expense-participations.js";
import { simplifyDebts, type PersonNet, type SimplifiedPayment } from "./simplify-debts.js";

export class CalculateGroupBalance {
    constructor(
        private readonly expenseRepository: IExpenseRepository,
        private readonly expenseParticipationRepository: IExpenseParticipationRepository,
        private readonly loanRepository: ILoanRepository,
    ) {}

    async execute(groupId: string): Promise<{ nets: PersonNet[]; payments: SimplifiedPayment[] }> {
        // listByGroup devuelve lo más reciente primero: se invierte para que los saldos conserven el orden de aparición.
        const expenses = (await this.expenseRepository.listByGroup(groupId)).reverse();
        const participations = await participationsByExpense(this.expenseParticipationRepository, expenses);
        const loans = await this.loanRepository.findByGroup(groupId);

        const netByUser = new Map<string, number>();
        const addNet = (userId: string, deltaCents: number) => {
            netByUser.set(userId, (netByUser.get(userId) ?? 0) + deltaCents);
        };

        for (const expense of expenses) {
            addNet(expense.paidBy, expense.amount.amountInCents);
            const shares = participations.get(expense.id) ?? [];
            for (const participation of shares) {
                addNet(participation.userId, -participation.amount.amountInCents);
            }
            addNet(expense.paidBy, -implicitPayerShareInCents(expense, shares));
        }

        for (const loan of loans) {
            addNet(loan.lenderId, loan.remainingBalance.amountInCents);
            addNet(loan.borrowerId, -loan.remainingBalance.amountInCents);
        }

        const nets: PersonNet[] = Array.from(netByUser.entries()).map(([userId, net]) => ({ userId, net }));
        const payments = simplifyDebts(nets);

        return { nets, payments };
    }
}
