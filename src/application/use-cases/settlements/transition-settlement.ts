import { randomUUID } from "node:crypto";
import type { SettlementPayment } from "../../../domain/entities/settlement-payment.js";
import { SettlementTransition } from "../../../domain/entities/settlement-transition.js";
import { SettlementStatus } from "../../../domain/enums.js";
import { NotFoundError } from "../../../domain/errors.js";
import { Permission } from "../../../domain/permissions.js";
import type { ISettlementHistoryRepository } from "../../../domain/repositories/settlement-history-repository.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { settlementSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { noopSettlementEvents, toSettlementEvent } from "../../settlement-events.js";
import type { SettlementEventPublisher } from "../../settlement-events.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { authorizeSettlement } from "./settlement-access.js";
import type { SettlementAccessRepositories } from "./settlement-access.js";
import { authorizeTransitionActor } from "./settlement-transition-policy.js";

export class TransitionSettlement {
    constructor(
        private readonly access: SettlementAccessRepositories,
        private readonly history: ISettlementHistoryRepository,
        private readonly ledger: CrossBalanceLedger,
        private readonly unitOfWork: UnitOfWork,
        private readonly ids: () => string = randomUUID,
        private readonly events: Pick<SettlementEventPublisher, "publish"> = noopSettlementEvents,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        settlementId: string;
        target: SettlementStatus;
        notes?: string | null;
    }): Promise<SettlementPayment> {
        const { updated, entry } = await this.unitOfWork.run(async () => {
            const { resource: seen, role } = await authorizeSettlement(
                this.access,
                input.context,
                input.settlementId,
                () => Permission.RESOURCE_WRITE_OWN,
            );
            await this.ledger.lock(seen.groupId);
            // La lectura previa no bloquea: el estado que decide es el vigente tras tomar el hogar.
            const current = await this.access.settlements.findById(seen.id);
            if (!current) throw new NotFoundError("resource not found");

            authorizeTransitionActor(current, current.status, input.target, input.context, role);
            const updated = current.transitionTo(input.target, new Date());
            if (input.target === SettlementStatus.VERIFIED_SETTLED) {
                await this.ledger.settle(current.groupId, current.fromUserId, current.toUserId, current.amount);
            }
            await this.access.settlements.save(updated);
            const entry = SettlementTransition.create({
                id: this.ids(),
                settlementId: current.id,
                fromStatus: current.status,
                toStatus: input.target,
                actorUserId: input.context.ownerUserId,
                notes: input.notes,
            });
            await this.history.append(entry);
            await this.domainEvents.record({
                type: DomainEventType.SETTLEMENT_STATUS_CHANGED,
                aggregateId: current.id,
                groupId: current.groupId,
                context: input.context,
                payload: { fromStatus: current.status, toStatus: input.target, historyEntryId: entry.id },
                before: settlementSnapshot(current),
                after: settlementSnapshot(updated),
            });
            return { updated, entry };
        });
        this.events.publish(toSettlementEvent(entry, updated.groupId));
        return updated;
    }
}
