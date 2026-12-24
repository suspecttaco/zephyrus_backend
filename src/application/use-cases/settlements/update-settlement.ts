import type { SettlementPayment } from "../../../domain/entities/settlement-payment.js";
import { SettlementStatus } from "../../../domain/enums.js";
import { BusinessConflictError } from "../../../domain/errors.js";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { settlementSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { authorizeSettlement, reloadSettlementLocked, settlementPermissionFor } from "./settlement-access.js";
import type { SettlementAccessRepositories } from "./settlement-access.js";

export class UpdateSettlement {
    constructor(
        private readonly access: SettlementAccessRepositories,
        private readonly unitOfWork: UnitOfWork,
        private readonly ledger: CrossBalanceLedger,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    execute(input: {
        context: AuthenticatedContext;
        settlementId: string;
        changes: { notes?: string | null; amountInCents?: number };
    }): Promise<SettlementPayment> {
        return this.unitOfWork.run(async () => {
            const { resource: seen } = await authorizeSettlement(
                this.access,
                input.context,
                input.settlementId,
                settlementPermissionFor(input.context),
            );
            const resource = await reloadSettlementLocked(this.access, seen);
            if (resource.status !== SettlementStatus.CALCULATED_PENDING) {
                throw new BusinessConflictError("only a pending settlement can be edited");
            }
            const updated = resource.with(input.changes);
            if (updated.amount.amountInCents > resource.amount.amountInCents) {
                await this.assertCoveredIfDeleted(updated);
            }
            await this.access.settlements.save(updated);
            const before = settlementSnapshot(resource);
            const after = settlementSnapshot(updated);
            await this.domainEvents.record({
                type: DomainEventType.SETTLEMENT_UPDATED,
                aggregateId: resource.id,
                groupId: resource.groupId,
                context: input.context,
                payload: { changed: ["notes", "amountInCents"].filter((key) => before[key] !== after[key]) },
                before,
                after,
            });
            return updated;
        });
    }

    private async assertCoveredIfDeleted(settlement: SettlementPayment): Promise<void> {
        const { groupId, fromUserId, toUserId, amount } = settlement;
        const { memberships } = this.access;
        const parties = await Promise.all([fromUserId, toUserId].map((id) => memberships.findActive(groupId, id)));
        if (parties.every(Boolean)) return;
        await this.ledger.assertOutstanding(groupId, fromUserId, toUserId, amount);
    }
}
