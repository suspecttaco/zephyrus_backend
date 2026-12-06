import { Permission } from "../../../domain/permissions.js";
import type { IExpenseParticipationRepository } from "../../../domain/repositories/expense-participation-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { authorizeExpense } from "./expense-access.js";
import type { ExpenseAccessRepositories } from "./expense-access.js";
import type { ExpenseWithParticipations } from "./create-expense-for-group.js";

export class GetExpense {
    constructor(
        private readonly access: ExpenseAccessRepositories,
        private readonly participations: IExpenseParticipationRepository,
    ) {}

    async execute(input: { context: AuthenticatedContext; expenseId: string }): Promise<ExpenseWithParticipations> {
        const { resource } = await authorizeExpense(
            this.access,
            input.context,
            input.expenseId,
            () => Permission.RESOURCE_READ,
        );
        return { expense: resource, participations: await this.participations.findByExpense(resource.id) };
    }
}
