import { SettlementStatus } from "../../../domain/enums.js";
import { BusinessConflictError } from "../../../domain/errors.js";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { settlementSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { authorizeSettlement, reloadSettlementLocked, settlementPermissionFor } from "./settlement-access.js";
import type { SettlementAccessRepositories } from "./settlement-access.js";

const DELETABLE: readonly SettlementStatus[] = [SettlementStatus.CALCULATED_PENDING, SettlementStatus.CANCELLED];

export class DeleteSettlement {
    constructor(
        private readonly access: SettlementAccessRepositories,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    execute(input: { context: AuthenticatedContext; settlementId: string }): Promise<void> {
        return this.unitOfWork.run(async () => {
            const { resource: seen } = await authorizeSettlement(
                this.access,
                input.context,
                input.settlementId,
                settlementPermissionFor(input.context),
            );
            const resource = await reloadSettlementLocked(this.access, seen);
            if (!DELETABLE.includes(resource.status)) {
                throw new BusinessConflictError("a settlement in progress or settled cannot be deleted");
            }
            await this.access.settlements.softDelete(resource.id, new Date());
            await this.domainEvents.record({
                type: DomainEventType.SETTLEMENT_DELETED,
                aggregateId: resource.id,
                groupId: resource.groupId,
                context: input.context,
                before: settlementSnapshot(resource),
            });
        });
    }
}
