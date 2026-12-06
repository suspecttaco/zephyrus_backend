import type { Account } from "../../domain/entities/account.js";
import type { AccountType, PurchaseCycle } from "../../domain/enums.js";
import { BusinessConflictError, NotFoundError } from "../../domain/errors.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import { DomainEventType } from "../../domain/domain-event-types.js";
import { lockAccounts } from "../guards/lock-accounts.js";
import { noopDomainEventRecorder } from "../domain-event-recorder.js";
import type { DomainEventRecorder } from "../domain-event-recorder.js";
import { accountSnapshot } from "../event-snapshots.js";
import type { RequestContext } from "../request-context.js";
import { directUnitOfWork } from "../unit-of-work.js";
import type { UnitOfWork } from "../unit-of-work.js";

export interface AccountChanges {
    name: string;
    creditLimitInCents?: number | null;
    cutOffDay?: number | null;
    paymentDueDays?: number | null;
    cutOffDayPurchaseCycle?: PurchaseCycle;
}

export class UpdateAccount {
    constructor(
        private readonly accountRepository: IAccountRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    async execute(input: {
        accountId: string;
        context: RequestContext;
        changes: AccountChanges;
        requestedType?: AccountType;
    }): Promise<Account> {
        return this.unitOfWork.run(async () => {
            const seen = await this.accountRepository.findById(input.accountId);
            if (seen?.userId !== input.context.ownerUserId) {
                throw new NotFoundError("account not found");
            }

            // Sobre la copia bloqueada: reescribir la fila leída antes pisaría el saldo de un movimiento concurrente.
            const account = (await lockAccounts(this.accountRepository, [seen.id])).get(seen.id);
            if (!account) throw new NotFoundError("account not found");

            if (input.requestedType !== undefined && input.requestedType !== account.type) {
                throw new BusinessConflictError("account type is immutable");
            }

            const updated = account.update(input.changes);
            await this.accountRepository.save(updated);
            await this.domainEvents.record({
                type: DomainEventType.ACCOUNT_UPDATED,
                aggregateId: account.id,
                groupId: null,
                context: input.context,
                payload: { type: account.type },
                before: accountSnapshot(account),
                after: accountSnapshot(updated),
            });
            return updated;
        });
    }
}
