import { randomUUID } from "node:crypto";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { Investment } from "../../../domain/entities/investment.js";
import { InvestmentReturnRecord } from "../../../domain/entities/investment-return-record.js";
import { Permission } from "../../../domain/permissions.js";
import type { IInvestmentReturnRepository } from "../../../domain/repositories/investment-return-repository.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { investmentSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { authorizeInvestment, reloadInvestmentLocked } from "./investment-access.js";
import type { InvestmentAccessRepositories } from "./investment-access.js";

export class RegisterInvestmentReturn {
    constructor(
        private readonly access: InvestmentAccessRepositories,
        private readonly returns: IInvestmentReturnRepository,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    execute(input: {
        context: AuthenticatedContext;
        investmentId: string;
        amountInCents: number;
        description?: string | null;
    }): Promise<{ investmentReturn: InvestmentReturnRecord; investment: Investment }> {
        const { context } = input;
        return this.unitOfWork.run(async () => {
            const { resource } = await authorizeInvestment(
                this.access,
                context,
                input.investmentId,
                Permission.RESOURCE_MANAGE,
            );
            const investment = await reloadInvestmentLocked(this.access, resource.investment);
            const before = investmentSnapshot(investment);
            const now = new Date();
            investment.registerReturn(input.amountInCents, now);
            const investmentReturn = InvestmentReturnRecord.create({
                id: randomUUID(),
                investmentId: investment.id,
                groupId: investment.groupId,
                amountInCents: input.amountInCents,
                description: input.description ?? null,
                registeredBy: context.ownerUserId.toLowerCase(),
                now,
            });
            await this.access.investments.save(investment);
            await this.returns.save(investmentReturn);
            await this.domainEvents.record({
                type: DomainEventType.INVESTMENT_RETURN_REGISTERED,
                aggregateId: investment.id,
                groupId: investment.groupId,
                context,
                payload: {
                    returnId: investmentReturn.id,
                    amountInCents: investmentReturn.amountInCents,
                    totalReturnInCents: investment.totalReturn,
                },
                before,
                after: investmentSnapshot(investment),
            });
            return { investmentReturn, investment };
        });
    }
}
