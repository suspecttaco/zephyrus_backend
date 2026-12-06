import { MovementType } from "../../domain/enums.js";
import type { IExpenseParticipationRepository } from "../../domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../../domain/repositories/expense-repository.js";
import type { Movement } from "../../domain/entities/movement.js";
import type { IDebtCollectionRepository } from "../../domain/repositories/debt-collection-repository.js";
import type { IPersonalDebtRepository } from "../../domain/repositories/personal-debt-repository.js";
import { PersonalDebtOrigin } from "../../domain/enums.js";
import type { IMovementRepository } from "../../domain/repositories/movement-repository.js";
import type {
    ExpenseFact,
    IReportDataRepository,
    MovementFact,
    MonthlyMovementFact,
    ReportRange,
    ShareFact,
} from "../../domain/repositories/report-data-repository.js";

export class InMemoryReportDataRepository implements IReportDataRepository {
    constructor(
        private readonly expenses: IExpenseRepository,
        private readonly participations: IExpenseParticipationRepository,
        private readonly movements: IMovementRepository,
        private readonly debts?: IPersonalDebtRepository,
        private readonly collections?: IDebtCollectionRepository,
    ) {}

    async expenseFacts(groupId: string, range: ReportRange, limit: number): Promise<ExpenseFact[]> {
        const expenses = await this.expenses.listByGroup(groupId, range);
        return expenses
            .map((expense) => ({
                id: expense.id,
                categoryId: expense.categoryId,
                paidBy: expense.paidBy,
                amountInCents: expense.amount.amountInCents,
                date: expense.date,
            }))
            .sort((a, b) => a.date.getTime() - b.date.getTime() || (a.id < b.id ? -1 : 1))
            .slice(0, limit);
    }

    async shareFacts(groupId: string, range: ReportRange, limit: number): Promise<ShareFact[]> {
        const expenses = await this.expenses.listByGroup(groupId, range);
        const participations = await this.participations.findByExpenseIds(expenses.map((expense) => expense.id));
        return participations
            .map((participation) => ({
                expenseId: participation.expenseId,
                userId: participation.userId,
                amountInCents: participation.amount.amountInCents,
            }))
            .slice(0, limit);
    }

    async movementFacts(accountIds: readonly string[], range: ReportRange, limit: number): Promise<MovementFact[]> {
        const facts: MovementFact[] = [];
        for (const accountId of accountIds) {
            for (const movement of await this.movements.findByAccount(accountId)) {
                const at = movement.date.getTime();
                if (
                    movement.type !== MovementType.EXPENSE ||
                    movement.isCashLoan ||
                    movement.accountId !== accountId ||
                    at < range.from.getTime() ||
                    at >= range.to.getTime()
                ) {
                    continue;
                }
                facts.push({
                    accountId,
                    category: movement.category,
                    amountInCents: movement.amount.amountInCents,
                });
                if (facts.length >= limit) return facts;
            }
        }
        return facts;
    }

    async monthlyMovementFacts(
        accountIds: readonly string[],
        range: ReportRange,
        limit: number,
    ): Promise<MonthlyMovementFact[]> {
        const wanted = new Set(accountIds);
        const unique = new Map<string, { order: number; movement: Movement }>();
        for (const accountId of wanted) {
            for (const movement of await this.movements.findByAccount(accountId)) {
                const at = movement.date.getTime();
                if (at < range.from.getTime() || at >= range.to.getTime() || unique.has(movement.id)) continue;
                unique.set(movement.id, { order: unique.size, movement });
            }
        }
        const kinds = await this.reimbursementKinds([...unique.values()].map(({ movement }) => movement));
        return [...unique.values()]
            .sort(
                (a, b) =>
                    a.movement.date.getTime() - b.movement.date.getTime() ||
                    a.order - b.order ||
                    (a.movement.id < b.movement.id ? -1 : 1),
            )
            .slice(0, limit)
            .map(({ movement }) => ({
                id: movement.id,
                accountId: movement.accountId,
                destinationAccountId: movement.destinationAccountId,
                type: movement.type,
                category: movement.category,
                amountInCents: movement.amount.amountInCents,
                cashLoan: movement.isCashLoan,
                reimbursementKind: kinds.get(movement.id) ?? null,
            }));
    }

    private async reimbursementKinds(movements: readonly Movement[]): Promise<Map<string, "EXPENSE" | "CASH_LOAN">> {
        const kinds = new Map<string, "EXPENSE" | "CASH_LOAN">();
        const linked = movements.filter((movement) => movement.debtCollectionId !== null);
        if (linked.length === 0 || !this.debts || !this.collections) return kinds;
        const collections = new Map(
            (await this.collections.findByIds(linked.map((movement) => movement.debtCollectionId ?? ""))).map(
                (collection) => [collection.id, collection],
            ),
        );
        for (const movement of linked) {
            const collection = collections.get(movement.debtCollectionId ?? "");
            const debt = collection ? await this.debts.findById(collection.debtId) : null;
            if (debt) {
                kinds.set(movement.id, debt.origin === PersonalDebtOrigin.CASH_LOAN ? "CASH_LOAN" : "EXPENSE");
            }
        }
        return kinds;
    }
}
