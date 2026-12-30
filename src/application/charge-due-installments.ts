import { randomUUID } from "node:crypto";
import type { CivilDate } from "../domain/civil-date.js";
import { DomainEventType } from "../domain/domain-event-types.js";
import type { Account } from "../domain/entities/account.js";
import type { JsonObject } from "../domain/entities/domain-event.js";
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

export function installmentChargeDate(chargeDate: CivilDate, zone: string): Date {
    return new Date(startOfCivilDay(chargeDate, zone).getTime() + NOON_OFFSET_MS);
}

export function createInstallmentCharge({
    purchase,
    number,
    amountInCents,
    chargeDate,
    zone,
}: {
    purchase: InstallmentPurchase;
    number: number;
    amountInCents: number;
    chargeDate: CivilDate;
    zone: string;
}): Movement {
    return Movement.create({
        id: randomUUID(),
        accountId: purchase.accountId,
        type: MovementType.EXPENSE,
        amountInCents,
        category: purchase.category,
        description: `Cargo de mensualidad ${String(number)}/${String(purchase.totalInstallments)}: ${purchase.description}`,
        date: installmentChargeDate(chargeDate, zone),
        installmentPurchaseId: purchase.id,
        installmentNumber: number,
    });
}

export function installmentChargedEvent({
    purchase,
    account,
    number,
    before,
    after,
}: {
    purchase: InstallmentPurchase;
    account: Account;
    number: number;
    before: JsonObject;
    after: JsonObject;
}): DomainEventDraft {
    return {
        type: DomainEventType.INSTALLMENT_PURCHASE_CHARGED,
        aggregateId: purchase.id,
        groupId: null,
        context: { ownerUserId: account.userId },
        payload: { accountId: purchase.accountId, installmentNumber: number, automatic: true },
        before,
        after,
    };
}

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
        const movement = createInstallmentCharge({
            purchase,
            number,
            amountInCents: purchase.nextChargeAmount.amountInCents,
            chargeDate,
            zone,
        });
        account.chargeReservedInstallment(movement.amount);
        purchase.chargeNext(following);
        movements.push(movement);
        events.push(
            installmentChargedEvent({
                purchase,
                account,
                number,
                before,
                after: installmentPurchaseSnapshot(purchase),
            }),
        );
    }
    return { movements, events };
}
