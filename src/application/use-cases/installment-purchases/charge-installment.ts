import { NotFoundError } from "../../../domain/errors.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../../../domain/repositories/movement-repository.js";
import { todayIn } from "../../business-date.js";
import { chargeDueInstallments } from "../../charge-due-installments.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import { lockAccounts } from "../../guards/lock-accounts.js";
import { noInstallmentDebtSync } from "../../installment-debt-sync.js";
import type { InstallmentDebtSync } from "../../installment-debt-sync.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export interface ChargeInstallmentResult {
    charged: number;
}

// El job es una intención: bajo el bloqueo compra -> cuenta se relee todo y lo que ya no aplica termina sin efecto, de
// modo que reintentos, dos workers o un barrido repetido nunca cargan dos veces la misma mensualidad.
export class ChargeInstallment {
    constructor(
        private readonly purchases: IInstallmentPurchaseRepository,
        private readonly movements: IMovementRepository,
        private readonly accounts: IAccountRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly debtSync: InstallmentDebtSync = noInstallmentDebtSync,
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    execute(input: { purchaseId: string; installmentNumber: number; now: Date }): Promise<ChargeInstallmentResult> {
        return this.unitOfWork.run(async () => {
            const purchase = await this.purchases.findByIdForUpdate(input.purchaseId);
            if (!purchase?.isActive) return { charged: 0 };
            const account = (await this.lockCard(purchase.accountId)) ?? null;
            if (account === null) return { charged: 0 };
            if (input.installmentNumber !== purchase.paidInstallments + 1) return { charged: 0 };

            const zone = await this.zones.forUser(account.userId);
            const today = todayIn(input.now, zone);
            const { movements, events } = chargeDueInstallments({ purchase, account, today, zone });
            if (movements.length === 0) return { charged: 0 };

            for (const movement of movements) await this.movements.save(movement);
            await this.accounts.save(account);
            await this.purchases.save(purchase);
            await this.debtSync.sync(purchase);
            for (const event of events) await this.domainEvents.record(event);
            return { charged: movements.length };
        });
    }

    // Una tarjeta borrada entre el barrido y el cargo no es un error: el cargo ya no aplica.
    private async lockCard(accountId: string) {
        try {
            return (await lockAccounts(this.accounts, [accountId])).get(accountId);
        } catch (error) {
            if (error instanceof NotFoundError) return undefined;
            throw error;
        }
    }
}
