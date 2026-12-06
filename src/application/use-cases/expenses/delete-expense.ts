import { BusinessConflictError } from "../../../domain/errors.js";
import type { IExpenseParticipationRepository } from "../../../domain/repositories/expense-participation-repository.js";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { expenseSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { authorizeExpense, expensePermissionFor, lockExpenseGroup } from "./expense-access.js";
import type { ExpenseAccessRepositories } from "./expense-access.js";

export class DeleteExpense {
    constructor(
        private readonly access: ExpenseAccessRepositories,
        private readonly participations: IExpenseParticipationRepository,
        private readonly ledger: CrossBalanceLedger,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    execute(input: { context: AuthenticatedContext; expenseId: string }): Promise<void> {
        return this.unitOfWork.run(async () => {
            await lockExpenseGroup(this.access, this.ledger, input.context, input.expenseId);
            const { resource } = await authorizeExpense(
                this.access,
                input.context,
                input.expenseId,
                expensePermissionFor(input.context),
            );
            if ((await this.access.debts?.sumOpenByExpense(resource.id)) ?? 0) {
                throw new BusinessConflictError("the expense still has household debts");
            }
            const shares = await this.participations.findByExpense(resource.id);
            const at = new Date();
            await this.access.expenses.softDelete(resource.id, at);
            await this.participations.softDeleteByExpense(resource.id, at);
            await this.ledger.reverse(resource, shares);
            await this.domainEvents.record({
                type: DomainEventType.EXPENSE_DELETED,
                aggregateId: resource.id,
                groupId: resource.groupId,
                context: input.context,
                before: expenseSnapshot(resource),
            });
        });
    }
}
