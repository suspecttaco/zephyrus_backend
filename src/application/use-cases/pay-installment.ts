import { randomUUID } from "node:crypto";
import { Movement } from "../../domain/entities/movement.js";
import { MovementType } from "../../domain/enums.js";
import { nextCutOffDate } from "../../domain/card-cutoff.js";
import { InstallmentCycleChargedError, NotFoundError } from "../../domain/errors.js";
import type { IInstallmentPurchaseRepository } from "../../domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../../domain/repositories/movement-repository.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import { DomainEventType } from "../../domain/domain-event-types.js";
import { todayIn } from "../business-date.js";
import { fixedTimeZoneResolver } from "../time-zone-resolver.js";
import type { TimeZoneResolver } from "../time-zone-resolver.js";
import { lockAccounts } from "../guards/lock-accounts.js";
import { noopDomainEventRecorder } from "../domain-event-recorder.js";
import type { DomainEventRecorder } from "../domain-event-recorder.js";
import { installmentPurchaseSnapshot } from "../event-snapshots.js";
import type { RequestContext } from "../request-context.js";
import { noInstallmentDebtSync } from "../installment-debt-sync.js";
import type { InstallmentDebtSync } from "../installment-debt-sync.js";
import { directUnitOfWork } from "../unit-of-work.js";
import type { UnitOfWork } from "../unit-of-work.js";

const CONFLICT_MESSAGES = {
    CYCLE_CHARGED: "the installment of the current cycle is already charged",
    CHARGED_FOR_CLOSING_CYCLE: "an installment of this purchase was already charged for the cycle that closes today",
} as const;

export class PayInstallment {
    constructor(
        private readonly installmentPurchaseRepository: IInstallmentPurchaseRepository,
        private readonly movementRepository: IMovementRepository,
        private readonly accountRepository: IAccountRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
        private readonly debtSync: InstallmentDebtSync = noInstallmentDebtSync,
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute(input: { purchaseId: string; context?: RequestContext }): Promise<Movement> {
        return this.unitOfWork.run(async () => {
            const purchase = await this.installmentPurchaseRepository.findByIdForUpdate(input.purchaseId);
            if (!purchase) throw new NotFoundError("installment purchase not found");

            const account = (await lockAccounts(this.accountRepository, [purchase.accountId])).get(purchase.accountId);
            if (!account) throw new NotFoundError("account not found");

            purchase.assertCanPayInstallment();
            const before = installmentPurchaseSnapshot(purchase);

            const instant = this.now();
            const today = todayIn(instant, await this.zones.forUser(account.userId));
            const effectiveDay = account.cutOffDay ?? purchase.chargeDay;
            // Una compra previa a N42 sin calendario se trata como con el ciclo en curso sin cargar.
            if (purchase.nextChargeDate === null) {
                purchase.initializeSchedule(nextCutOffDate(effectiveDay, today));
            } else {
                const conflict = purchase.cycleChargeConflict(effectiveDay, today);
                if (conflict) throw new InstallmentCycleChargedError(conflict, CONFLICT_MESSAGES[conflict]);
            }

            const movement = Movement.create({
                id: randomUUID(),
                accountId: purchase.accountId,
                type: MovementType.EXPENSE,
                amountInCents: purchase.nextChargeAmount.amountInCents,
                description: `Installment payment: ${purchase.description}`,
                date: instant,
                installmentPurchaseId: purchase.id,
                installmentNumber: purchase.paidInstallments + 1,
            });

            account.chargeReservedInstallment(movement.amount);
            purchase.chargeNext(effectiveDay);

            await this.movementRepository.save(movement);
            await this.accountRepository.save(account);
            await this.installmentPurchaseRepository.save(purchase);
            await this.debtSync.sync(purchase, input.context);
            await this.domainEvents.record({
                type: DomainEventType.INSTALLMENT_PURCHASE_PAID,
                aggregateId: purchase.id,
                groupId: null,
                context: input.context ?? { ownerUserId: account.userId },
                payload: { accountId: purchase.accountId },
                before,
                after: installmentPurchaseSnapshot(purchase),
            });

            return movement;
        });
    }
}
