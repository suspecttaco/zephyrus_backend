import { civilToIso, daysBetween, daysInMonth, type CivilDate } from "../domain/civil-date.js";
import type { InstallmentPurchase } from "../domain/entities/installment-purchase.js";
import type { InstallmentPurchaseCount } from "../domain/repositories/installment-purchase-repository.js";

export interface InstallmentChargeRef {
    purchaseId: string;
    accountId: string;
    accountName: string;
    description: string;
    date: string;
    amountInCents: number;
}

export interface InstallmentCountPair {
    purchases: number;
    cards: number;
}

export interface InstallmentPurchasesSummary {
    totalDebtInCents: number;
    activePlans: number;
    activeCards: number;
    month: string;
    monthDueInCents: number;
    monthPlans: number;
    nextCharge: InstallmentChargeRef | null;
    followingCharge: InstallmentChargeRef | null;
    coveredInstallments: number;
    totalInstallments: number;
    counts: { active: InstallmentCountPair; finished: InstallmentCountPair; all: InstallmentCountPair };
}

interface ScheduledCharge {
    purchase: InstallmentPurchase;
    date: CivilDate;
}

function chargeOrder(left: ScheduledCharge, right: ScheduledCharge): number {
    return (
        daysBetween(right.date, left.date) ||
        left.purchase.createdAt.getTime() - right.purchase.createdAt.getTime() ||
        (left.purchase.id < right.purchase.id ? -1 : left.purchase.id > right.purchase.id ? 1 : 0)
    );
}

// Todas las cifras de dinero y avance salen de las compras activas con las fórmulas de la entidad, para que memoria
// y Postgres coincidan; `finished` solo necesita los conteos agregados por cuenta.
export function summarizeInstallmentPurchases(input: {
    purchases: readonly InstallmentPurchase[];
    counts: readonly InstallmentPurchaseCount[];
    accountNames: ReadonlyMap<string, string>;
    today: CivilDate;
}): InstallmentPurchasesSummary {
    const active = input.purchases.filter((purchase) => purchase.isActive);
    const lastDayOfMonth: CivilDate = {
        year: input.today.year,
        month: input.today.month,
        day: daysInMonth(input.today.year, input.today.month),
    };

    let totalDebtInCents = 0;
    let monthDueInCents = 0;
    let monthPlans = 0;
    let coveredInstallments = 0;
    let totalInstallments = 0;
    const activeCards = new Set<string>();
    for (const purchase of active) {
        totalDebtInCents += purchase.remainingDebt.amountInCents;
        coveredInstallments += purchase.paidInstallments + purchase.advancedInstallments;
        totalInstallments += purchase.totalInstallments;
        activeCards.add(purchase.accountId);
        const date = purchase.nextChargeDate;
        if (date !== null && daysBetween(date, lastDayOfMonth) >= 0) {
            monthDueInCents += purchase.nextChargeAmount.amountInCents;
            monthPlans += 1;
        }
    }

    const scheduled: ScheduledCharge[] = [];
    for (const purchase of active) {
        const date = purchase.nextChargeDate;
        if (date !== null) scheduled.push({ purchase, date });
    }
    scheduled.sort(chargeOrder);
    const toRef = (charge: ScheduledCharge | undefined): InstallmentChargeRef | null =>
        charge === undefined
            ? null
            : {
                  purchaseId: charge.purchase.id,
                  accountId: charge.purchase.accountId,
                  accountName: input.accountNames.get(charge.purchase.accountId) ?? "",
                  description: charge.purchase.description,
                  date: civilToIso(charge.date),
                  amountInCents: charge.purchase.nextChargeAmount.amountInCents,
              };

    const finishedRows = input.counts.filter((row) => !row.active && row.count > 0);
    const finishedCards = new Set(finishedRows.map((row) => row.accountId));
    const finishedPurchases = finishedRows.reduce((sum, row) => sum + row.count, 0);
    const allCards = new Set([...activeCards, ...finishedCards]);

    return {
        totalDebtInCents,
        activePlans: active.length,
        activeCards: activeCards.size,
        month: `${String(input.today.year).padStart(4, "0")}-${String(input.today.month).padStart(2, "0")}`,
        monthDueInCents,
        monthPlans,
        nextCharge: toRef(scheduled[0]),
        followingCharge: toRef(scheduled[1]),
        coveredInstallments,
        totalInstallments,
        counts: {
            active: { purchases: active.length, cards: activeCards.size },
            finished: { purchases: finishedPurchases, cards: finishedCards.size },
            all: { purchases: active.length + finishedPurchases, cards: allCards.size },
        },
    };
}
