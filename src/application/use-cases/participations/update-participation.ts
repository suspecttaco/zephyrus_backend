import { ExpenseParticipation } from "../../../domain/entities/expense-participation.js";
import { Money } from "../../../domain/value-objects/money.js";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { participationSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import {
    assertDebtCapacityRespected,
    assertWithinExpenseAmount,
    authorizeParticipation,
    lockParticipationGroup,
    participationPermissionFor,
} from "./participation-access.js";
import type { ParticipationAccessRepositories } from "./participation-access.js";

export class UpdateParticipation {
    constructor(
        private readonly access: ParticipationAccessRepositories,
        private readonly ledger: CrossBalanceLedger,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    execute(input: {
        context: AuthenticatedContext;
        participationId: string;
        amountInCents: number;
    }): Promise<ExpenseParticipation> {
        return this.unitOfWork.run(async () => {
            await lockParticipationGroup(this.access, this.ledger, input.context, input.participationId);
            const { resource } = await authorizeParticipation(
                this.access,
                input.context,
                input.participationId,
                participationPermissionFor(input.context),
            );
            const { participation, expense } = resource;
            await assertWithinExpenseAmount(this.access.participations, expense, input.amountInCents, participation.id);
            await assertDebtCapacityRespected(this.access.participations, this.access.debts, expense, {
                userId: participation.userId,
                nextInCents: input.amountInCents,
                excludingId: participation.id,
            });

            const updated = ExpenseParticipation.restore({
                ...participation.toProps(),
                amount: Money.fromCents(input.amountInCents),
            });
            await this.access.participations.save(updated);
            await this.ledger.adjustShare(
                expense,
                participation.userId,
                participation.amount.amountInCents,
                input.amountInCents,
            );
            await this.domainEvents.record({
                type: DomainEventType.PARTICIPATION_UPDATED,
                aggregateId: participation.id,
                groupId: expense.groupId,
                context: input.context,
                payload: { expenseId: expense.id, userId: participation.userId, amountInCents: input.amountInCents },
                before: participationSnapshot(participation),
                after: participationSnapshot(updated),
            });
            return updated;
        });
    }
}
