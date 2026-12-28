import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { Loan } from "../../../domain/entities/loan.js";
import { ForbiddenError, UnprocessableEntityError } from "../../../domain/errors.js";
import { Permission, canInGroup } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { loanSnapshot } from "../../event-snapshots.js";
import { authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import { asReference, requireMembers } from "../../guards/group-references.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { RegisterLoan } from "../register-loan.js";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";

export class RegisterLoanForGroup {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly registerLoan: RegisterLoan,
        private readonly ledger: CrossBalanceLedger,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
    ) {}

    execute(input: {
        context: AuthenticatedContext;
        groupId: string;
        lenderId: string;
        borrowerId: string;
        amountInCents: number;
        description: string;
    }): Promise<Loan> {
        return this.unitOfWork.run(async () => {
            const { group, role } = await asReference(
                authorizeInGroupLocked({
                    context: input.context,
                    groupId: input.groupId,
                    permission: Permission.RESOURCE_WRITE_OWN,
                    groups: this.groups,
                    memberships: this.memberships,
                }),
            );
            // Misma fila que authorizeInGroupLocked ya tomó: el libro exige su propio lock antes de escribir saldos.
            await this.ledger.lock(group.id);

            const actor = input.context.ownerUserId.toLowerCase();
            const isParty = actor === input.lenderId.toLowerCase() || actor === input.borrowerId.toLowerCase();
            if (!isParty && !canInGroup(role, Permission.RESOURCE_MANAGE)) throw new ForbiddenError("forbidden");
            if (input.lenderId.toLowerCase() === input.borrowerId.toLowerCase()) {
                throw new UnprocessableEntityError("a loan needs two different users");
            }
            await requireMembers(this.memberships, group.id, [input.lenderId, input.borrowerId]);

            assertWithinLimit("loans", await this.registerLoan.countUnsettled(group.id), this.limits);

            const loan = await this.registerLoan.execute({
                groupId: group.id,
                lenderId: input.lenderId,
                borrowerId: input.borrowerId,
                loanedAmountInCents: input.amountInCents,
                description: input.description,
                createdBy: actor,
            });
            await this.ledger.recordLoan(loan, loan.loanedAmount);
            await this.domainEvents.record({
                type: DomainEventType.LOAN_REGISTERED,
                aggregateId: loan.id,
                groupId: group.id,
                context: input.context,
                payload: {
                    amountInCents: loan.loanedAmount.amountInCents,
                    lenderId: loan.lenderId,
                    borrowerId: loan.borrowerId,
                },
                after: loanSnapshot(loan),
            });
            return loan;
        });
    }
}
