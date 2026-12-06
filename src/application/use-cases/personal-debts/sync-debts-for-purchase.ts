import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { InstallmentPurchase } from "../../../domain/entities/installment-purchase.js";
import { PersonalDebtCancelReason } from "../../../domain/enums.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";
import type { InstallmentDebtSync } from "../../installment-debt-sync.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { personalDebtSnapshot } from "../../event-snapshots.js";

// Se invoca con la compra y su cuenta ya bloqueadas; asigna el estado de la compra, no suma, así que repetirla no
// duplica efectos.
export class SyncDebtsForPurchase implements InstallmentDebtSync {
    constructor(
        private readonly debts: IPersonalDebtRepository,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
    ) {}

    async sync(purchase: InstallmentPurchase, origin: { ipAddress?: string | null } = {}): Promise<void> {
        const at = this.now();
        for (const debt of await this.debts.findByPurchaseForUpdate(purchase.id)) {
            if (!debt.isActive) continue;
            const context = { ownerUserId: debt.creditorUserId, ipAddress: origin.ipAddress ?? null };
            if (purchase.status === "CANCELLED") {
                const cancelled = debt.cancel(PersonalDebtCancelReason.PURCHASE_CANCELLED, at);
                await this.debts.save(cancelled);
                await this.domainEvents.record({
                    type: DomainEventType.PERSONAL_DEBT_CANCELLED,
                    aggregateId: debt.id,
                    groupId: null,
                    context,
                    payload: { reason: PersonalDebtCancelReason.PURCHASE_CANCELLED },
                    before: personalDebtSnapshot(debt),
                    after: personalDebtSnapshot(cancelled),
                });
                continue;
            }
            const synced = debt.syncInstallments(purchase.paidInstallments, purchase.advancedInstallments, at);
            if (synced === debt) continue;
            await this.debts.save(synced);
            await this.domainEvents.record({
                type: DomainEventType.PERSONAL_DEBT_INSTALLMENTS_SYNCED,
                aggregateId: debt.id,
                groupId: null,
                context,
                payload: {
                    chargedInstallments: purchase.paidInstallments,
                    advancedInstallments: purchase.advancedInstallments,
                },
            });
        }
    }
}
