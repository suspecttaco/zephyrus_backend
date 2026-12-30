import { randomUUID } from "node:crypto";
import { OTHER_PERSONAL_CATEGORY } from "../domain/category-list.js";
import type { CivilDate } from "../domain/civil-date.js";
import type { Account } from "../domain/entities/account.js";
import { InstallmentPurchase } from "../domain/entities/installment-purchase.js";
import type { Movement } from "../domain/entities/movement.js";
import { AccountType, PurchaseCycle } from "../domain/enums.js";
import { UnprocessableEntityError } from "../domain/errors.js";
import type { JsonObject } from "../domain/entities/domain-event.js";
import { todayIn } from "./business-date.js";
import type { CategoryResolver } from "./category-resolver.js";
import { chargeDueInstallments } from "./charge-due-installments.js";
import type { DomainEventDraft } from "./domain-event-recorder.js";
import { installmentPurchaseSnapshot } from "./event-snapshots.js";
import { assertPurchasePostingRange } from "./posting-info.js";

export interface InstallmentPurchaseFields {
    accountId: string;
    description: string;
    totalAmountInCents: number;
    totalInstallments: number;
    monthlyPaymentInCents: number;
    category?: string | null;
    postedDate?: CivilDate | null;
}

export function assertUsableCard(account: Account | null | undefined, ownerUserId: string): asserts account is Account {
    if (account?.userId !== ownerUserId) throw new UnprocessableEntityError("the account does not exist");
    if (account.type !== AccountType.CREDIT) {
        throw new UnprocessableEntityError("installment purchases require a credit account");
    }
}

export async function assertPurchaseCategory(
    categories: CategoryResolver,
    ownerUserId: string,
    category: string | null | undefined,
): Promise<void> {
    if (category == null || category === OTHER_PERSONAL_CATEGORY) return;
    await categories.assertAssignable({ userId: ownerUserId }, category);
}

// Archivar solo lo impiden las compras activas: reactivar una con la categoría archivada dejaría una.
export async function assertReactivationCategory(
    categories: CategoryResolver,
    ownerUserId: string,
    before: InstallmentPurchase,
    after: InstallmentPurchase,
): Promise<void> {
    if (before.status === "SETTLED" && after.status === "ACTIVE") {
        await assertPurchaseCategory(categories, ownerUserId, after.category);
    }
}

// Alta y simulación comparten este cálculo para no divergir; muta la cuenta que recibe.
export function registerPurchase({
    account,
    fields,
    now,
    zone,
}: {
    account: Account;
    fields: InstallmentPurchaseFields;
    now: Date;
    zone: string;
}): { purchase: InstallmentPurchase; created: JsonObject; movements: Movement[]; events: DomainEventDraft[] } {
    const { postedDate = null, ...purchaseFields } = fields;
    if (postedDate !== null && account.cutOffDay === null) {
        throw new UnprocessableEntityError("postedDate requires a card with a cut-off day");
    }
    assertPurchasePostingRange(now, postedDate, zone);
    // El día de cargo sigue al corte de la tarjeta; sin corte manda el día del alta (se ajusta en meses cortos).
    const today = todayIn(now, zone);
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        ...purchaseFields,
        startDate: now,
        schedule: {
            chargeDay: account.cutOffDay ?? today.day,
            today,
            cycle: account.cutOffDay === null ? null : (account.cutOffDayPurchaseCycle ?? PurchaseCycle.NEXT),
            postedDate,
        },
    });
    account.reserveCredit(purchase.remainingDebt);
    const created = installmentPurchaseSnapshot(purchase);
    const { movements, events } = chargeDueInstallments({ purchase, account, today, zone });
    return { purchase, created, movements, events };
}
