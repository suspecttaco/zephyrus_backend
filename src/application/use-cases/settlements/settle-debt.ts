import { randomUUID } from "node:crypto";
import { SettlementStatus } from "../../../domain/enums.js";
import { SettlementPayment } from "../../../domain/entities/settlement-payment.js";
import { SettlementTransition } from "../../../domain/entities/settlement-transition.js";
import { ForbiddenError, UnprocessableEntityError } from "../../../domain/errors.js";
import { Permission, canInGroup } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { ISettlementHistoryRepository } from "../../../domain/repositories/settlement-history-repository.js";
import type { ISettlementRepository } from "../../../domain/repositories/settlement-repository.js";
import { Money } from "../../../domain/value-objects/money.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import { authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import { asReference, requireMemberships } from "../../guards/group-references.js";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { settlementSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { noopSettlementEvents, toSettlementEvent } from "../../settlement-events.js";
import type { SettlementEventPublisher } from "../../settlement-events.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export class SettleDebt {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly settlements: ISettlementRepository,
        private readonly history: ISettlementHistoryRepository,
        private readonly ledger: CrossBalanceLedger,
        private readonly unitOfWork: UnitOfWork,
        private readonly events: Pick<SettlementEventPublisher, "publish"> = noopSettlementEvents,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        fromUserId: string;
        toUserId: string;
        amountInCents: number;
        notes?: string | null;
    }): Promise<{ settlement: SettlementPayment; remaining: Money }> {
        const { settlement, remaining, entry } = await this.unitOfWork.run(async () => {
            const { group, role } = await asReference(
                authorizeInGroupLocked({
                    context: input.context,
                    groupId: input.groupId,
                    permission: Permission.RESOURCE_WRITE_OWN,
                    groups: this.groups,
                    memberships: this.memberships,
                }),
            );
            // Misma fila que authorizeInGroupLocked ya tomó: el libro exige su propio lock previo a leer el par.
            await this.ledger.lock(group.id);
            if (input.fromUserId !== input.context.ownerUserId && !canInGroup(role, Permission.RESOURCE_MANAGE)) {
                throw new ForbiddenError("forbidden");
            }
            if (input.fromUserId === input.toUserId) {
                throw new UnprocessableEntityError("a settlement needs two different users");
            }
            await requireMemberships(this.memberships, group.id, [input.fromUserId, input.toUserId]);

            const amount = Money.fromCents(input.amountInCents);
            const remaining = await this.ledger.settle(group.id, input.fromUserId, input.toUserId, amount);

            const now = new Date();
            const settlement = SettlementPayment.create({
                id: randomUUID(),
                groupId: group.id,
                fromUserId: input.fromUserId,
                toUserId: input.toUserId,
                amountInCents: input.amountInCents,
                notes: input.notes,
            }).with({ status: SettlementStatus.VERIFIED_SETTLED, paidAt: now, verifiedAt: now });
            await this.settlements.save(settlement);
            const entry = SettlementTransition.create({
                id: randomUUID(),
                settlementId: settlement.id,
                fromStatus: null,
                toStatus: SettlementStatus.VERIFIED_SETTLED,
                actorUserId: input.context.ownerUserId,
            });
            await this.history.append(entry);
            await this.domainEvents.record({
                type: DomainEventType.SETTLEMENT_SETTLED,
                aggregateId: settlement.id,
                groupId: group.id,
                context: input.context,
                payload: {
                    amountInCents: input.amountInCents,
                    remainingInCents: remaining.amountInCents,
                    historyEntryId: entry.id,
                },
                after: settlementSnapshot(settlement),
            });
            return { settlement, remaining, entry };
        });
        this.events.publish(toSettlementEvent(entry, settlement.groupId));
        return { settlement, remaining };
    }
}
