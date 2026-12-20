import { addDays, civilToIso, daysBetween, parseCivilIso } from "../../../domain/civil-date.js";
import type { CivilDate } from "../../../domain/civil-date.js";
import type { Account } from "../../../domain/entities/account.js";
import type { InstallmentPurchase } from "../../../domain/entities/installment-purchase.js";
import { AccountType } from "../../../domain/enums.js";
import { compareCivil } from "../../../domain/recurring-schedule.js";
import type { CycleAccount } from "../../../domain/statement-cycle.js";
import { scheduledInstallmentCharges } from "../../installment-projection.js";
import type { MyPayment } from "../my-share/my-share-loader.js";
import type { RecurringOccurrence } from "../recurring-payments/list-recurring-payment-occurrences.js";
import { compareText } from "./dashboard-cards.js";
import { MAX_UPCOMING_ITEMS } from "./dashboard-types.js";
import type { DashboardCard, UpcomingItem, UpcomingKind } from "./dashboard-types.js";

const KIND_ORDER: readonly UpcomingKind[] = ["CARD_PAYMENT", "INSTALLMENT", "RECURRING_PAYMENT", "DEBT"];

export interface HouseholdDebts {
    groupId: string;
    name: string;
    payments: readonly MyPayment[];
}

function hasCycle(account: Account): account is Account & CycleAccount {
    return account.type === AccountType.CREDIT && account.cutOffDay !== null;
}

function dated(
    today: CivilDate,
    date: CivilDate,
    item: Omit<UpcomingItem, "dueDate" | "daysUntilDue" | "overdue">,
): UpcomingItem {
    const daysUntilDue = daysBetween(today, date);
    return { ...item, dueDate: civilToIso(date), daysUntilDue, overdue: daysUntilDue < 0 };
}

function compareItems(a: UpcomingItem, b: UpcomingItem): number {
    if (a.dueDate !== b.dueDate) {
        if (a.dueDate === null) return 1;
        if (b.dueDate === null) return -1;
        return compareText(a.dueDate, b.dueDate);
    }
    return (
        KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
        compareText(a.sourceId, b.sourceId) ||
        (a.installmentNumber ?? 0) - (b.installmentNumber ?? 0)
    );
}

export function buildUpcoming(input: {
    today: CivilDate;
    days: number;
    cards: readonly DashboardCard[];
    accounts: readonly Account[];
    purchases: readonly InstallmentPurchase[];
    occurrences: readonly RecurringOccurrence[];
    debts: readonly HouseholdDebts[];
}): { windowDays: number; items: UpcomingItem[]; truncated: boolean } {
    const { today, days } = input;
    const limit = addDays(today, days);
    const names = new Map(input.accounts.map((account) => [account.id, account.name]));
    const items: UpcomingItem[] = [];

    for (const card of input.cards) {
        const statement = card.payableInCents !== null;
        const deadline = statement ? card.statementDueDate : (card.currentPaymentDueDate ?? card.nextPaymentDueDate);
        const amount = card.payableInCents ?? card.usedCreditInCents;
        if (amount <= 0 || deadline === null || deadline > civilToIso(limit)) continue;
        const date = parseCivilIso(deadline);
        if (date === null) continue;
        items.push(
            dated(today, date, {
                kind: "CARD_PAYMENT",
                sourceId: card.accountId,
                accountId: card.accountId,
                accountName: card.name,
                description: card.name,
                amountInCents: amount,
                installmentNumber: null,
                totalInstallments: null,
            }),
        );
    }

    const cardById = new Map(input.accounts.filter(hasCycle).map((account) => [account.id, account]));
    for (const purchase of input.purchases) {
        const card = cardById.get(purchase.accountId);
        if (card === undefined) continue;
        const charges = scheduledInstallmentCharges(card, purchase, ({ chargeDate }) =>
            compareCivil(chargeDate, limit) <= 0 ? "include" : "stop",
        );
        for (const charge of charges) {
            items.push(
                dated(today, charge.chargeDate, {
                    kind: "INSTALLMENT",
                    sourceId: purchase.id,
                    accountId: card.id,
                    accountName: card.name,
                    description: purchase.description,
                    amountInCents: charge.amountInCents,
                    installmentNumber: charge.installmentNumber,
                    totalInstallments: charge.totalInstallments,
                }),
            );
        }
    }

    for (const occurrence of input.occurrences) {
        if (occurrence.status === "CONFIRMED") continue;
        items.push(
            dated(today, occurrence.date, {
                kind: "RECURRING_PAYMENT",
                sourceId: occurrence.paymentId,
                accountId: occurrence.accountId,
                accountName: names.get(occurrence.accountId) ?? null,
                description: occurrence.name,
                amountInCents: occurrence.amountInCents,
                installmentNumber: null,
                totalInstallments: null,
            }),
        );
    }

    // Las deudas de hogar y los préstamos no tienen fecha límite en el modelo: se listan sin fecha, no con una inventada.
    for (const debt of input.debts) {
        for (const payment of debt.payments) {
            if (payment.role !== "debtor") continue;
            items.push({
                kind: "DEBT",
                sourceId: debt.groupId,
                accountId: null,
                accountName: null,
                description: debt.name,
                dueDate: null,
                daysUntilDue: null,
                overdue: false,
                amountInCents: payment.amountInCents,
                installmentNumber: null,
                totalInstallments: null,
            });
        }
    }

    items.sort(compareItems);
    return {
        windowDays: days,
        items: items.slice(0, MAX_UPCOMING_ITEMS),
        truncated: items.length > MAX_UPCOMING_ITEMS,
    };
}
