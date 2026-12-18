import { randomUUID } from "node:crypto";
import { InstallmentPurchase } from "../../domain/entities/installment-purchase.js";
import { PurchaseCycle } from "../../domain/enums.js";
import { DomainValidationError, NotFoundError } from "../../domain/errors.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../domain/repositories/installment-purchase-repository.js";
import { DomainEventType } from "../../domain/domain-event-types.js";
import { DEFAULT_TIME_ZONE } from "../../domain/time-zone-catalog.js";
import { todayIn } from "../business-date.js";
import { fixedTimeZoneResolver } from "../time-zone-resolver.js";
import type { TimeZoneResolver } from "../time-zone-resolver.js";
import { lockAccounts } from "../guards/lock-accounts.js";
import { noopDomainEventRecorder } from "../domain-event-recorder.js";
import type { DomainEventRecorder } from "../domain-event-recorder.js";
import { installmentPurchaseSnapshot } from "../event-snapshots.js";
import type { RequestContext } from "../request-context.js";
import { directUnitOfWork } from "../unit-of-work.js";
import type { UnitOfWork } from "../unit-of-work.js";

export class CreateInstallmentPurchase {
    constructor(
        private readonly installmentPurchaseRepository: IInstallmentPurchaseRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly accountRepository?: IAccountRepository,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute(input: {
        accountId: string;
        description: string;
        totalAmountInCents: number;
        totalInstallments: number;
        monthlyPaymentInCents: number;
        context?: RequestContext;
    }): Promise<InstallmentPurchase> {
        const { context, ...fields } = input;
        return this.unitOfWork.run(async () => {
            // Con repositorio de cuentas la alta reserva el crédito igual que la ruta HTTP; sin él solo guarda la compra.
            const account = this.accountRepository
                ? (await lockAccounts(this.accountRepository, [fields.accountId])).get(fields.accountId)
                : undefined;
            const today = todayIn(this.now(), account ? await this.zones.forUser(account.userId) : DEFAULT_TIME_ZONE);
            const purchase = InstallmentPurchase.create({
                id: randomUUID(),
                ...fields,
                schedule: account
                    ? {
                          chargeDay: account.cutOffDay ?? today.day,
                          today,
                          cycle:
                              account.cutOffDay === null
                                  ? PurchaseCycle.NEXT
                                  : (account.cutOffDayPurchaseCycle ?? PurchaseCycle.NEXT),
                      }
                    : undefined,
            });
            if (account && this.accountRepository) {
                account.reserveCredit(purchase.remainingDebt);
                await this.accountRepository.save(account);
            }
            await this.installmentPurchaseRepository.save(purchase);
            await this.domainEvents.record({
                type: DomainEventType.INSTALLMENT_PURCHASE_CREATED,
                aggregateId: purchase.id,
                groupId: null,
                context: context ?? { ownerUserId: await this.ownerOf(purchase.accountId) },
                payload: { accountId: purchase.accountId },
                after: installmentPurchaseSnapshot(purchase),
            });
            return purchase;
        });
    }

    // Sin contexto el actor es el propietario de la cuenta; sin ninguno de los dos no hay a quién atribuir el evento.
    private async ownerOf(accountId: string): Promise<string> {
        if (!this.accountRepository) throw new DomainValidationError("an actor is required to record the purchase");
        const account = await this.accountRepository.findById(accountId);
        if (!account) throw new NotFoundError("account not found");
        return account.userId;
    }
}
