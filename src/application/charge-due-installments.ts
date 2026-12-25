import { randomUUID } from "node:crypto";
import type { CivilDate } from "../domain/civil-date.js";
import { DomainEventType } from "../domain/domain-event-types.js";
import type { Account } from "../domain/entities/account.js";
import type { InstallmentPurchase } from "../domain/entities/installment-purchase.js";
import { Movement } from "../domain/entities/movement.js";
import { MovementType } from "../domain/enums.js";
import { nextChargeDateAfter } from "../domain/installment-schedule.js";
import { nextCycleOpening } from "../domain/statement-cycle.js";
import type { DomainEventDraft } from "./domain-event-recorder.js";
import { installmentPurchaseSnapshot } from "./event-snapshots.js";
import { startOfCivilDay } from "./month-range.js";
import { hasStatementCycle } from "./statement-activity.js";

// A medianoche, un cambio de zona hacia el oeste pasaría el cargo al ciclo que acaba de cerrar.
const NOON_OFFSET_MS = 12 * 60 * 60 * 1000;

// Muta la compra y la cuenta; el llamador persiste todo dentro de su transacción.
export function chargeDueInstallments({
    purchase,
    account,
    today,
    zone,
}: {
    purchase: InstallmentPurchase;
    account: Account;
    today: CivilDate;
    zone: string;
}): { movements: Movement[]; events: DomainEventDraft[] } {
    const following = hasStatementCycle(account)
        ? (previous: CivilDate) => nextCycleOpening(account, previous)
        : (previous: CivilDate) => nextChargeDateAfter(purchase.chargeDay, previous);
    const movements: Movement[] = [];
    const events: DomainEventDraft[] = [];
    // Una caída del worker deja varias mensualidades vencidas: se cargan en orden, cada una con su fecha.
    while (purchase.isChargeDue(today)) {
        const before = installmentPurchaseSnapshot(purchase);
        const chargeDate = purchase.nextChargeDate;
        if (chargeDate === null) break;
        const number = purchase.paidInstallments + 1;
        const movement = Movement.create({
            id: randomUUID(),
            accountId: purchase.accountId,
            type: MovementType.EXPENSE,
            amountInCents: purchase.nextChargeAmount.amountInCents,
            description: `Cargo de mensualidad ${String(number)}/${String(purchase.totalInstallments)}: ${purchase.description}`,
            date: new Date(startOfCivilDay(chargeDate, zone).getTime() + NOON_OFFSET_MS),
            installmentPurchaseId: purchase.id,
            installmentNumber: number,
        });
        account.chargeReservedInstallment(movement.amount);
        purchase.chargeNext(following);
        movements.push(movement);
        events.push({
            type: DomainEventType.INSTALLMENT_PURCHASE_CHARGED,
            aggregateId: purchase.id,
            groupId: null,
            context: { ownerUserId: account.userId },
            payload: { accountId: purchase.accountId, installmentNumber: number, automatic: true },
            before,
            after: installmentPurchaseSnapshot(purchase),
        });
    }
    return { movements, events };
}
