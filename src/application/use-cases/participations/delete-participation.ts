import { DomainEventType } from "../../../domain/domain-event-types.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { participationSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { authorizeParticipation, lockParticipationGroup, participationPermissionFor } from "./participation-access.js";
import type { ParticipationAccessRepositories } from "./participation-access.js";

export class DeleteParticipation {
    constructor(
        private readonly access: ParticipationAccessRepositories,
        private readonly ledger: CrossBalanceLedger,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    execute(input: { context: AuthenticatedContext; participationId: string }): Promise<void> {
        return this.unitOfWork.run(async () => {
            await lockParticipationGroup(this.access, this.ledger, input.context, input.participationId);
            const { resource } = await authorizeParticipation(
                this.access,
                input.context,
                input.participationId,
                participationPermissionFor(input.context),
            );
            const { participation, expense } = resource;
            await this.access.participations.softDelete(participation.id, new Date());
            await this.ledger.adjustShare(expense, participation.userId, participation.amount.amountInCents, 0);
            await this.domainEvents.record({
                type: DomainEventType.PARTICIPATION_DELETED,
                aggregateId: participation.id,
                groupId: expense.groupId,
                context: input.context,
                payload: {
                    expenseId: expense.id,
                    userId: participation.userId,
                    amountInCents: participation.amount.amountInCents,
                },
                before: participationSnapshot(participation),
            });
        });
    }
}
