import type { Budget } from "../../domain/entities/budget.js";
import type { JsonObject, StoredDomainEvent } from "../../domain/entities/domain-event.js";
import type { IBudgetRepository } from "../../domain/repositories/budget-repository.js";
import type { IExpenseRepository } from "../../domain/repositories/expense-repository.js";
import type { CategoryResolver } from "../category-resolver.js";
import type { RealtimeMessage } from "./realtime-types.js";

interface ExpenseState {
    categoryId: string;
    date: Date;
    amountInCents: number;
}

function stateOf(snapshot: JsonObject | null): ExpenseState | null {
    if (!snapshot) return null;
    const { categoryId, date, amountInCents, deletedAt } = snapshot;
    if (typeof categoryId !== "string" || typeof date !== "string" || typeof amountInCents !== "number") return null;
    if (typeof deletedAt === "string") return null;
    const parsed = new Date(date);
    return Number.isNaN(parsed.getTime()) ? null : { categoryId, date: parsed, amountInCents };
}

// Los periodos son semiabiertos [inicio, fin), igual que los repositorios.
const within = (budget: Budget, state: ExpenseState): boolean =>
    state.categoryId === budget.categoryId && state.date >= budget.periodStart && state.date < budget.periodEnd;

export class BudgetExceededDetector {
    constructor(
        private readonly budgets: Pick<IBudgetRepository, "findOverlapping">,
        private readonly expenses: Pick<IExpenseRepository, "listByGroup">,
        private readonly categories?: Pick<CategoryResolver, "namesFor">,
    ) {}

    // Corre tras el commit, así que el gasto acumulado ya incluye el cambio; el previo se reconstruye restándolo.
    async detect(stored: StoredDomainEvent): Promise<RealtimeMessage[]> {
        const { event } = stored;
        const groupId = event.groupId;
        const after = stateOf(event.after);
        if (groupId === null || after === null) return [];
        const before = stateOf(event.before);

        const nextMs = new Date(after.date.getTime() + 1);
        const candidates = (await this.budgets.findOverlapping(groupId, after.categoryId, after.date, nextMs)).filter(
            (budget) => within(budget, after),
        );

        const messages: RealtimeMessage[] = [];
        for (const budget of candidates) {
            const spent = (await this.expenses.listByGroup(groupId, { from: budget.periodStart, to: budget.periodEnd }))
                .filter((expense) => expense.categoryId === budget.categoryId)
                .reduce((total, expense) => total + expense.amount.amountInCents, 0);
            const previous =
                spent - after.amountInCents + (before && within(budget, before) ? before.amountInCents : 0);
            const limit = budget.limitAmount.amountInCents;
            if (previous <= limit && spent > limit) {
                const names = await this.categories?.namesFor({ groupId }, [budget.categoryId]);
                const categoryName = names?.get(budget.categoryId);
                messages.push({
                    id: `${event.id}:${budget.id}`,
                    type: "budget.exceeded",
                    occurredAt: event.occurredAt.toISOString(),
                    groupId,
                    data: {
                        budgetId: budget.id,
                        categoryId: budget.categoryId,
                        ...(categoryName === undefined ? {} : { categoryName }),
                        limitAmountInCents: limit,
                        spentAmountInCents: spent,
                    },
                });
            }
        }
        return messages;
    }
}
