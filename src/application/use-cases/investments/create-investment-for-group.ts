import { randomUUID } from "node:crypto";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { Investment } from "../../../domain/entities/investment.js";
import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IInvestmentRepository } from "../../../domain/repositories/investment-repository.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { investmentSnapshot } from "../../event-snapshots.js";
import { authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import { asReference } from "../../guards/group-references.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";
import { countActiveInvestments } from "../../resource-usage.js";

export class CreateInvestmentForGroup {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly investments: IInvestmentRepository,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
    ) {}

    execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        name: string;
        expectedReturn?: number | null;
    }): Promise<Investment> {
        return this.unitOfWork.run(async () => {
            // Gestionar es un permiso del rol en el hogar: el miembro sin rol de administrador recibe 403.
            const { group } = await asReference(
                authorizeInGroupLocked({
                    context: input.context,
                    groupId: input.groupId,
                    permission: Permission.RESOURCE_MANAGE,
                    groups: this.groups,
                    memberships: this.memberships,
                }),
            );
            const active = await countActiveInvestments(this.investments, group.id);
            assertWithinLimit("investments", active, this.limits);
            const investment = Investment.create({
                id: randomUUID(),
                groupId: group.id,
                name: input.name,
                expectedReturn: input.expectedReturn ?? null,
                createdBy: input.context.ownerUserId,
            });
            await this.investments.save(investment);
            await this.domainEvents.record({
                type: DomainEventType.INVESTMENT_CREATED,
                aggregateId: investment.id,
                groupId: group.id,
                context: input.context,
                payload: { name: investment.name, expectedReturn: investment.expectedReturn },
                after: investmentSnapshot(investment),
            });
            return investment;
        });
    }
}
