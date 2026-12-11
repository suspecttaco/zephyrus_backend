import { BusinessConflictError, NotFoundError } from "../../domain/errors.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import type { IMovementRepository } from "../../domain/repositories/movement-repository.js";
import type { IInstallmentPurchaseRepository } from "../../domain/repositories/installment-purchase-repository.js";
import type { IRecurringPaymentRepository } from "../../domain/repositories/recurring-payment-repository.js";
import { DomainEventType } from "../../domain/domain-event-types.js";
import { lockAccounts } from "../guards/lock-accounts.js";
import { noopDomainEventRecorder } from "../domain-event-recorder.js";
import type { DomainEventRecorder } from "../domain-event-recorder.js";
import { accountSnapshot } from "../event-snapshots.js";
import type { RequestContext } from "../request-context.js";
import { directUnitOfWork } from "../unit-of-work.js";
import type { UnitOfWork } from "../unit-of-work.js";

export class DeleteAccount {
    constructor(
        private readonly accountRepository: IAccountRepository,
        private readonly movementRepository: IMovementRepository,
        private readonly installmentPurchaseRepository: IInstallmentPurchaseRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly recurringPayments: Pick<IRecurringPaymentRepository, "existsByAccount"> = {
            existsByAccount: () => Promise.resolve(false),
        },
    ) {}

    async execute(input: { accountId: string; context: RequestContext }): Promise<void> {
        return this.unitOfWork.run(async () => {
            const seen = await this.accountRepository.findById(input.accountId);
            if (seen?.userId !== input.context.ownerUserId) {
                throw new NotFoundError("account not found");
            }

            // Las altas de movimiento y de compra bloquean esta misma fila: nada nuevo entra entre las
            // comprobaciones y el borrado.
            const account = (await lockAccounts(this.accountRepository, [seen.id])).get(seen.id);
            if (!account) throw new NotFoundError("account not found");

            const movements = await this.movementRepository.findByAccount(account.id);
            if (movements.length > 0) {
                throw new BusinessConflictError("account has movements as source or destination");
            }

            const purchases = await this.installmentPurchaseRepository.findByAccount(account.id);
            if (purchases.length > 0) {
                throw new BusinessConflictError("account has linked installment purchases");
            }

            if (await this.recurringPayments.existsByAccount(account.id)) {
                throw new BusinessConflictError("account has recurring payments");
            }

            if (!account.currentBalance.isZero()) {
                throw new BusinessConflictError("account balance or debt is not zero");
            }

            await this.accountRepository.delete(account.id);
            await this.domainEvents.record({
                type: DomainEventType.ACCOUNT_DELETED,
                aggregateId: account.id,
                groupId: null,
                context: input.context,
                payload: { type: account.type },
                before: accountSnapshot(account),
            });
        });
    }
}
