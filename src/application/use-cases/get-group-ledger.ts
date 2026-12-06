import type { IExpenseParticipationRepository } from "../../domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../../domain/repositories/expense-repository.js";
import type { ILoanRepository } from "../../domain/repositories/loan-repository.js";
import { implicitPayerShareInCents, participationsByExpense } from "./group-expense-participations.js";

export interface GroupLedgerEntry {
    type: "expense" | "loan";
    id: string;
    description: string;
    amountInCents: number;
    date: Date;
    involvedUserIds: string[];
    implicitPayerShareInCents: number;
}

export class GetGroupLedger {
    constructor(
        private readonly expenseRepository: IExpenseRepository,
        private readonly expenseParticipationRepository: IExpenseParticipationRepository,
        private readonly loanRepository: ILoanRepository,
    ) {}

    async execute(groupId: string): Promise<GroupLedgerEntry[]> {
        const [expenses, loans] = await Promise.all([
            this.expenseRepository.listByGroup(groupId),
            this.loanRepository.findByGroup(groupId),
        ]);
        const participations = await participationsByExpense(this.expenseParticipationRepository, expenses);

        const expenseEntries: GroupLedgerEntry[] = expenses.map((e) => ({
            type: "expense",
            id: e.id,
            description: e.description,
            amountInCents: e.amount.amountInCents,
            date: e.date,
            involvedUserIds: [e.paidBy, ...(participations.get(e.id) ?? []).map((share) => share.userId)],
            implicitPayerShareInCents: implicitPayerShareInCents(e, participations.get(e.id) ?? []),
        }));

        const loanEntries: GroupLedgerEntry[] = loans.map((l) => ({
            type: "loan",
            id: l.id,
            description: l.description,
            amountInCents: l.loanedAmount.amountInCents,
            date: l.date,
            involvedUserIds: [l.lenderId, l.borrowerId],
            implicitPayerShareInCents: 0,
        }));

        return [...expenseEntries, ...loanEntries].sort(
            (a, b) => b.date.getTime() - a.date.getTime() || (a.id === b.id ? 0 : a.id < b.id ? -1 : 1),
        );
    }
}
