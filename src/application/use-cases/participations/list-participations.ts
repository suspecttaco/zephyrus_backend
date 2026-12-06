import type { ExpenseParticipation } from "../../../domain/entities/expense-participation.js";
import { Permission } from "../../../domain/permissions.js";
import type { IExpenseParticipationRepository } from "../../../domain/repositories/expense-participation-repository.js";
import type { ParticipationSortField } from "../../../domain/repositories/expense-participation-repository.js";
import type { Page, PageQuery, SortQuery } from "../../../domain/repositories/pagination.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { authorizeExpense } from "../expenses/expense-access.js";
import type { ExpenseAccessRepositories } from "../expenses/expense-access.js";

export class ListParticipations {
    constructor(
        private readonly access: ExpenseAccessRepositories,
        private readonly participations: IExpenseParticipationRepository,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        expenseId: string;
        query: PageQuery & SortQuery<ParticipationSortField>;
    }): Promise<Page<ExpenseParticipation>> {
        const { resource } = await authorizeExpense(
            this.access,
            input.context,
            input.expenseId,
            () => Permission.RESOURCE_READ,
        );
        return this.participations.list({ ...input.query, expenseId: resource.id });
    }
}
