import { randomUUID } from "node:crypto";
import { ExpenseParticipation } from "../../../domain/entities/expense-participation.js";
import { BusinessConflictError } from "../../../domain/errors.js";
import { permissionForOwnership } from "../../guards/authorize-in-group.js";
import { asReference, requireMembers } from "../../guards/group-references.js";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { participationSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { authorizeExpense, lockExpenseGroup } from "../expenses/expense-access.js";
import {
    assertDebtCapacityRespected,
    assertWithinExpenseAmount,
    isParticipationOwner,
} from "./participation-access.js";
import type { ParticipationAccessRepositories } from "./participation-access.js";

export class CreateParticipation {
    constructor(
        private readonly access: ParticipationAccessRepositories,
        private readonly ledger: CrossBalanceLedger,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    execute(input: {
        context: AuthenticatedContext;
        expenseId: string;
        userId: string;
        amountInCents: number;
    }): Promise<ExpenseParticipation> {
        return this.unitOfWork.run(async () => {
            await lockExpenseGroup(this.access, this.ledger, input.context, input.expenseId);
            const { resource: expense } = await asReference(
                authorizeExpense(this.access, input.context, input.expenseId, (candidate) =>
                    permissionForOwnership(isParticipationOwner(input.context, candidate, input.userId)),
                ),
            );
            await requireMembers(this.access.memberships, expense.groupId, [input.userId]);

            const existing = await this.access.participations.list({
                expenseId: expense.id,
                userId: input.userId,
                page: 1,
                limit: 1,
            });
            if (existing.total > 0) throw new BusinessConflictError("the user already has a participation");
            await assertWithinExpenseAmount(this.access.participations, expense, input.amountInCents);
            await assertDebtCapacityRespected(this.access.participations, this.access.debts, expense, {
                userId: input.userId,
                nextInCents: input.amountInCents,
            });

            const participation = ExpenseParticipation.create({
                id: randomUUID(),
                expenseId: expense.id,
                userId: input.userId,
                amountInCents: input.amountInCents,
            });
            await this.access.participations.save(participation);
            await this.ledger.adjustShare(expense, participation.userId, 0, input.amountInCents);
            await this.domainEvents.record({
                type: DomainEventType.PARTICIPATION_CREATED,
                aggregateId: participation.id,
                groupId: expense.groupId,
                context: input.context,
                payload: { expenseId: expense.id, userId: participation.userId, amountInCents: input.amountInCents },
                after: participationSnapshot(participation),
            });
            return participation;
        });
    }
}
