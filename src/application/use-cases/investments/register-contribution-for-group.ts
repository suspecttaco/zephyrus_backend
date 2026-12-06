import { randomUUID } from "node:crypto";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { Investment } from "../../../domain/entities/investment.js";
import { InvestmentContributionRecord } from "../../../domain/entities/investment-contribution-record.js";
import { Movement } from "../../../domain/entities/movement.js";
import { MovementCategory, MovementType } from "../../../domain/enums.js";
import { ForbiddenError, UnprocessableEntityError } from "../../../domain/errors.js";
import { Permission, can } from "../../../domain/permissions.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IInvestmentContributionRepository } from "../../../domain/repositories/investment-contribution-repository.js";
import type { IMovementRepository } from "../../../domain/repositories/movement-repository.js";
import { groupRoleToUserRole } from "../../../domain/user-roles.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { investmentSnapshot } from "../../event-snapshots.js";
import { asReference } from "../../guards/group-references.js";
import { lockAccounts } from "../../guards/lock-accounts.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { authorizeInvestment, reloadInvestmentLocked } from "./investment-access.js";
import type { InvestmentAccessRepositories } from "./investment-access.js";

export class RegisterContributionForGroup {
    constructor(
        private readonly access: InvestmentAccessRepositories,
        private readonly contributions: IInvestmentContributionRepository,
        private readonly movements: IMovementRepository,
        private readonly accounts: IAccountRepository,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    execute(input: {
        context: AuthenticatedContext;
        investmentId: string;
        accountId: string;
        amountInCents: number;
    }): Promise<{ contribution: InvestmentContributionRecord; investment: Investment }> {
        const { context } = input;
        const actor = context.ownerUserId.toLowerCase();

        return this.unitOfWork.run(async () => {
            const { resource } = await authorizeInvestment(
                this.access,
                context,
                input.investmentId,
                Permission.RESOURCE_WRITE_OWN,
            );
            // Orden fijo de bloqueos: hogar, luego cuentas (ningún camino toma cuentas y después el hogar).
            const investment = await reloadInvestmentLocked(this.access, resource.investment);

            // El aporte descuenta de una cuenta personal del actor: el administrador global que no es miembro
            // (o es lector) no puede aportar aunque authorizeResource lo deje pasar.
            const membership = await this.access.memberships.find(investment.groupId, actor);
            if (!membership || !can(groupRoleToUserRole(membership.role), Permission.RESOURCE_WRITE_OWN)) {
                throw new ForbiddenError("forbidden", "not_owner_or_member");
            }

            // Cuenta ausente y cuenta ajena dan la misma respuesta para no revelar cuentas de otros.
            const seen = await this.accounts.findById(input.accountId);
            if (seen?.userId.toLowerCase() !== actor) {
                throw new UnprocessableEntityError("the account does not exist");
            }

            const before = investmentSnapshot(investment);
            const locked = await asReference(lockAccounts(this.accounts, [seen.id]));
            const account = locked.get(seen.id);
            if (!account) throw new UnprocessableEntityError("the account does not exist");

            const now = new Date();
            investment.registerContribution(actor, input.amountInCents, now);
            const movement = Movement.create({
                id: randomUUID(),
                accountId: account.id,
                type: MovementType.EXPENSE,
                amountInCents: input.amountInCents,
                category: MovementCategory.OTHER,
                description: `Aporte a inversión: ${investment.name}`,
                date: now,
            });
            account.applyMovement(movement.type, movement.amount);
            const contribution = InvestmentContributionRecord.create({
                id: randomUUID(),
                investmentId: investment.id,
                groupId: investment.groupId,
                userId: actor,
                amountInCents: input.amountInCents,
                now,
            });

            await this.movements.save(movement);
            await this.accounts.save(account);
            await this.access.investments.save(investment);
            await this.contributions.save(contribution);
            // El evento no lleva la cuenta ni el movimiento: el grupo no debe poder inferir saldos personales.
            await this.domainEvents.record({
                type: DomainEventType.INVESTMENT_CONTRIBUTION_REGISTERED,
                aggregateId: investment.id,
                groupId: investment.groupId,
                context,
                payload: {
                    contributionId: contribution.id,
                    amountInCents: contribution.amount.amountInCents,
                    investedInCents: investment.investedAmount.amountInCents,
                },
                before,
                after: investmentSnapshot(investment),
            });
            return { contribution, investment };
        });
    }
}
