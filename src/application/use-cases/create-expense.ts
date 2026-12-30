import { randomUUID } from "node:crypto";
import { ExpenseParticipation } from "../../domain/entities/expense-participation.js";
import { Expense } from "../../domain/entities/expense.js";
import { ExpenseSplitMismatchError, InvalidExpenseError } from "../../domain/errors.js";
import type { IExpenseParticipationRepository } from "../../domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../../domain/repositories/expense-repository.js";
import { Money } from "../../domain/value-objects/money.js";
import type { CrossBalanceLedger } from "../cross-balance-ledger.js";
import type { UnitOfWork } from "../unit-of-work.js";

export interface CreateExpenseInput {
    groupId: string;
    paidBy: string;
    categoryId: string;
    customCategory?: boolean;
    shoppingListId?: string | null;
    amountInCents: number;
    description: string;
    notes?: string | null;
    date?: Date;
    split: { userId: string; amountInCents: number }[];
}

export interface CreatedExpense {
    expense: Expense;
    participations: ExpenseParticipation[];
}

export class CreateExpense {
    constructor(
        private readonly expenseRepository: IExpenseRepository,
        private readonly expenseParticipationRepository: IExpenseParticipationRepository,
        private readonly ledger: CrossBalanceLedger,
        private readonly unitOfWork: UnitOfWork,
    ) {}

    async execute(input: CreateExpenseInput): Promise<CreatedExpense> {
        const expenseId = randomUUID();
        const { amount } = Expense.validate(input);

        if (input.split.length === 0) {
            throw new InvalidExpenseError("expense must be split among at least one member");
        }
        const userIds = input.split.map((entry) => entry.userId);
        if (new Set(userIds).size !== userIds.length) {
            throw new InvalidExpenseError("a member cannot appear twice in a split");
        }
        const participations = input.split.map((entry) =>
            ExpenseParticipation.create({
                id: randomUUID(),
                expenseId,
                userId: entry.userId,
                amountInCents: entry.amountInCents,
            }),
        );

        const splitTotal = participations.reduce((sum, share) => sum.add(share.amount), Money.zero());
        if (!splitTotal.equals(amount)) {
            throw new ExpenseSplitMismatchError(
                `split total (${splitTotal.toString()}) does not match expense amount (${amount.toString()})`,
            );
        }

        return this.unitOfWork.run(async () => {
            await this.ledger.lock(input.groupId);
            const expense = Expense.create({
                id: expenseId,
                groupId: input.groupId,
                folio: await this.expenseRepository.nextFolio(input.groupId),
                paidBy: input.paidBy,
                categoryId: input.categoryId,
                customCategory: input.customCategory,
                shoppingListId: input.shoppingListId,
                description: input.description,
                notes: input.notes,
                amountInCents: input.amountInCents,
                date: input.date,
            });
            await this.expenseRepository.save(expense);
            for (const participation of participations) {
                await this.expenseParticipationRepository.save(participation);
            }
            await this.ledger.record(expense, participations);
            return { expense, participations };
        });
    }
}
