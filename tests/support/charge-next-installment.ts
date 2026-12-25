import { ChargeInstallment } from "../../src/application/use-cases/installment-purchases/charge-installment.js";
import { noopDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import type { DomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import { noInstallmentDebtSync } from "../../src/application/installment-debt-sync.js";
import type { InstallmentDebtSync } from "../../src/application/installment-debt-sync.js";
import { startOfCivilDay } from "../../src/application/month-range.js";
import { fixedTimeZoneResolver } from "../../src/application/time-zone-resolver.js";
import type { TimeZoneResolver } from "../../src/application/time-zone-resolver.js";
import { directUnitOfWork } from "../../src/application/unit-of-work.js";
import type { UnitOfWork } from "../../src/application/unit-of-work.js";
import { NotFoundError } from "../../src/domain/errors.js";
import type { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import type { Movement } from "../../src/domain/entities/movement.js";
import { nextChargeDateAfter } from "../../src/domain/installment-schedule.js";
import type { IAccountRepository } from "../../src/domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../src/domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../../src/domain/repositories/movement-repository.js";
import { todayIn } from "../../src/application/business-date.js";
import { DEFAULT_TIME_ZONE } from "../../src/domain/time-zone-catalog.js";

export const chargeNextOn = (purchase: InstallmentPurchase, chargeDay: number = purchase.chargeDay) =>
    purchase.chargeNext((previous) => nextChargeDateAfter(chargeDay, previous));

// Adelanta el reloj al día del siguiente cargo y lo ejecuta con el caso de uso real.
export class ChargeNextInstallment {
    constructor(
        private readonly purchases: IInstallmentPurchaseRepository,
        private readonly movements: IMovementRepository,
        private readonly accounts: IAccountRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        _now?: () => Date,
        private readonly debtSync: InstallmentDebtSync = noInstallmentDebtSync,
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute({ purchaseId }: { purchaseId: string; context?: unknown }): Promise<Movement> {
        const purchase = await this.purchases.findById(purchaseId);
        if (!purchase) throw new NotFoundError("installment purchase not found");
        purchase.assertCanPayInstallment();
        if (purchase.nextChargeDate === null) {
            purchase.initializeSchedule(todayIn(new Date(), DEFAULT_TIME_ZONE));
            await this.purchases.save(purchase);
        }
        const date = purchase.nextChargeDate;
        if (date === null) throw new Error("the purchase has no next charge");
        const number = purchase.paidInstallments + 1;
        const charge = new ChargeInstallment(
            this.purchases,
            this.movements,
            this.accounts,
            this.unitOfWork,
            this.domainEvents,
            this.debtSync,
            this.zones,
        );
        const now = new Date(startOfCivilDay(date, DEFAULT_TIME_ZONE).getTime() + 12 * 60 * 60 * 1000);
        await charge.execute({ purchaseId, installmentNumber: number, now });
        const movement = (await this.movements.findByAccount(purchase.accountId)).find(
            (row) => row.installmentPurchaseId === purchaseId && row.installmentNumber === number,
        );
        if (!movement) throw new Error("the installment was not charged");
        return movement;
    }
}
