import { randomUUID } from "node:crypto";
import { todayIn } from "../../src/application/business-date.js";
import { chargeDueInstallments } from "../../src/application/charge-due-installments.js";
import { registerPurchase } from "../../src/application/installment-registration.js";
import { planReschedule } from "../../src/application/installment-reschedule.js";
import { civilToIso, parseCivilIso, type CivilDate } from "../../src/domain/civil-date.js";
import { Account } from "../../src/domain/entities/account.js";
import type { Movement } from "../../src/domain/entities/movement.js";
import { AccountType, PurchaseCycle } from "../../src/domain/enums.js";
import { DEFAULT_TIME_ZONE } from "../../src/domain/time-zone-catalog.js";

export const ZONE = DEFAULT_TIME_ZONE;

export const civil = (iso: string): CivilDate => {
    const parsed = parseCivilIso(iso);
    if (parsed === null) throw new Error(`invalid date ${iso}`);
    return parsed;
};

export const noon = (iso: string): Date => new Date(`${iso}T18:00:00Z`);

export interface Scenario {
    cut?: number | null;
    cycle?: PurchaseCycle;
    start: string;
    total?: number;
    posted?: string | null;
    today?: string;
}

// Registra con la misma función que el alta y deja cargado lo que venza hasta `today`.
export function scenario({
    cut = 18,
    cycle = PurchaseCycle.NEXT,
    start,
    total = 6,
    posted = null,
    today = start,
}: Scenario) {
    const account = Account.create({
        id: randomUUID(),
        userId: randomUUID(),
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
        cutOffDay: cut,
        cutOffDayPurchaseCycle: cut === null ? undefined : cycle,
    });
    const { purchase, movements } = registerPurchase({
        account,
        fields: {
            accountId: account.id,
            description: "Laptop",
            totalAmountInCents: total * 1_000,
            totalInstallments: total,
            monthlyPaymentInCents: 1_000,
            postedDate: posted === null ? null : civil(posted),
        },
        now: noon(start),
        zone: ZONE,
    });
    movements.push(...chargeDueInstallments({ purchase, account, today: civil(today), zone: ZONE }).movements);
    return { account, purchase, movements, today };
}

export type Registered = ReturnType<typeof scenario>;

export const reschedule = (world: Registered, posted: string | null, today = world.today) =>
    planReschedule({
        purchase: world.purchase,
        account: world.account,
        movements: world.movements,
        postedDate: posted === null ? null : civil(posted),
        today: civil(today),
        zone: ZONE,
    });

export const datesOf = (movements: readonly Movement[]): string[] =>
    [...movements]
        .sort((a, b) => (a.installmentNumber ?? 0) - (b.installmentNumber ?? 0))
        .map((movement) => civilToIso(todayIn(movement.date, ZONE)));

// Estado que quedaría tras aplicar el plan sobre los movimientos previos.
export function movementsAfter(before: readonly Movement[], plan: ReturnType<typeof reschedule>): Movement[] {
    const byId = new Map(before.map((movement) => [movement.id, movement]));
    for (const movement of plan.removed) byId.delete(movement.id);
    for (const movement of plan.saved) byId.set(movement.id, movement);
    return [...byId.values()];
}

export const money = (account: Account) => [
    account.currentBalance.amountInCents,
    account.installmentReserved.amountInCents,
];
