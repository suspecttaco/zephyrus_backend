import { randomUUID } from "node:crypto";
import { Account } from "../../domain/entities/account.js";
import type { AccountType, PurchaseCycle } from "../../domain/enums.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import { DomainEventType } from "../../domain/domain-event-types.js";
import { noopDomainEventRecorder } from "../domain-event-recorder.js";
import type { DomainEventRecorder } from "../domain-event-recorder.js";
import { accountSnapshot } from "../event-snapshots.js";
import type { RequestContext } from "../request-context.js";
import { directUnitOfWork } from "../unit-of-work.js";
import type { UnitOfWork } from "../unit-of-work.js";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit } from "../resource-limits.js";
import type { ResourceLimits } from "../resource-limits.js";
import type { IUserRepository } from "../../domain/repositories/user-repository.js";

export class CreateAccount {
    constructor(
        private readonly accountRepository: IAccountRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly users?: Pick<IUserRepository, "findByIdForQuota">,
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
    ) {}

    async execute(input: {
        userId: string;
        name: string;
        type: AccountType;
        creditLimitInCents?: number;
        cutOffDay?: number;
        paymentDueDays?: number;
        cutOffDayPurchaseCycle?: PurchaseCycle;
        context?: RequestContext;
    }): Promise<Account> {
        const { context, ...fields } = input;
        return this.unitOfWork.run(async () => {
            // El dueño se bloquea antes de contar para que dos altas simultáneas no pasen ambas.
            await this.users?.findByIdForQuota(fields.userId);
            assertWithinLimit("accounts", (await this.accountRepository.findByUser(fields.userId)).length, this.limits);
            const account = Account.create({ id: randomUUID(), ...fields });
            await this.accountRepository.save(account);
            await this.domainEvents.record({
                type: DomainEventType.ACCOUNT_CREATED,
                aggregateId: account.id,
                groupId: null,
                context: context ?? { ownerUserId: account.userId },
                payload: { type: account.type },
                after: accountSnapshot(account),
            });
            return account;
        });
    }
}
