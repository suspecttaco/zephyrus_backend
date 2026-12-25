import { billedAtCutOff as asHistoric } from "./historic-movement.js";
import { randomUUID } from "node:crypto";
import { chargeNextOn } from "./charge-next-installment.js";
import { Account } from "../../src/domain/entities/account.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { RecurringPayment } from "../../src/domain/entities/recurring-payment.js";
import { AccountType, MovementType, PurchaseCycle, RecurringFrequency, UserRole } from "../../src/domain/enums.js";
import type { CivilDate } from "../../src/domain/civil-date.js";
import type { MovementCategory } from "../../src/domain/enums.js";
import type { MemoryRepositories } from "../helpers.js";
import { startEntitiesApp, type EntitiesApp } from "./entities-support.js";

// Mediodia del 12 de diciembre de 2026 en Ciudad de Mexico, sin importar cuando corra la prueba.
export const CYCLE_NOW = new Date("2026-12-12T18:00:00.000Z");

export async function seedCard(
    repos: MemoryRepositories,
    userId: string,
    props: { name?: string; cutOffDay?: number; cycle?: PurchaseCycle; paymentDueDays?: number | null } = {},
): Promise<Account> {
    const account = Account.create({
        id: randomUUID(),
        userId,
        name: props.name ?? "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 10_000_000,
        cutOffDay: props.cutOffDay ?? 15,
        cutOffDayPurchaseCycle: props.cycle ?? PurchaseCycle.NEXT,
        paymentDueDays: props.paymentDueDays === undefined ? 20 : props.paymentDueDays,
    });
    await repos.accountRepository.save(account);
    return account;
}

export async function seedDebit(repos: MemoryRepositories, userId: string, name = "Debito"): Promise<Account> {
    const account = Account.create({ id: randomUUID(), userId, name, type: AccountType.DEBIT });
    await repos.accountRepository.save(account);
    return account;
}

export async function seedMovement(
    repos: MemoryRepositories,
    props: {
        accountId: string;
        type?: MovementType;
        category?: MovementCategory;
        cents?: number;
        date: string;
        postedDate?: CivilDate;
        destinationAccountId?: string;
        installmentPurchaseId?: string;
        installmentNumber?: number;
        recurring?: { paymentId: string; occurrenceDate: CivilDate };
        description?: string;
        createdAt?: Date;
        billedAtCutOff?: boolean;
    },
): Promise<Movement> {
    const type = props.type ?? MovementType.EXPENSE;
    const movement = Movement.create({
        id: randomUUID(),
        accountId: props.accountId,
        destinationAccountId: props.destinationAccountId,
        type,
        amountInCents: props.cents ?? 1_000,
        category: props.category ?? null,
        description: props.description ?? "Compra",
        date: new Date(props.date),
        createdAt: props.createdAt,
        postedDate: props.postedDate ?? null,
        installmentPurchaseId: props.installmentPurchaseId ?? null,
        installmentNumber: props.installmentNumber ?? (props.installmentPurchaseId === undefined ? null : 1),
        recurringPaymentId: props.recurring?.paymentId ?? null,
        occurrenceDate: props.recurring?.occurrenceDate ?? null,
    });
    const stored = props.billedAtCutOff ? asHistoric(movement) : movement;
    await repos.movementRepository.save(stored);
    return stored;
}

// Compra a plazos con la proxima mensualidad el dia de corte indicado; `charged` mensualidades ya cargadas.
export async function seedInstallments(
    repos: MemoryRepositories,
    card: Account,
    props: { total: number; charged?: number; monthly?: number; today: CivilDate; description?: string },
): Promise<InstallmentPurchase> {
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: card.id,
        description: props.description ?? "Laptop",
        totalAmountInCents: props.total * (props.monthly ?? 1_000),
        totalInstallments: props.total,
        monthlyPaymentInCents: props.monthly ?? 1_000,
        schedule: {
            chargeDay: card.cutOffDay ?? 15,
            today: props.today,
            cycle: null,
        },
    });
    for (let index = 0; index < (props.charged ?? 0); index += 1) chargeNextOn(purchase, card.cutOffDay ?? 15);
    await repos.installmentPurchaseRepository.save(purchase);
    return purchase;
}

export async function seedRecurring(
    repos: MemoryRepositories,
    props: {
        userId: string;
        accountId: string;
        payDay: number;
        processingDays?: number;
        name?: string;
        amountInCents?: number;
        startDate?: CivilDate;
    },
): Promise<RecurringPayment> {
    const payment = RecurringPayment.create({
        id: randomUUID(),
        userId: props.userId,
        name: props.name ?? "Internet",
        amountInCents: props.amountInCents ?? 59_900,
        frequency: RecurringFrequency.MONTHLY,
        payDay: props.payDay,
        payMonth: null,
        startDate: props.startDate ?? { year: 2026, month: 1, day: 1 },
        accountId: props.accountId,
        category: null,
        processingDays: props.processingDays ?? 0,
    });
    await repos.recurringPaymentRepository.save(payment);
    return payment;
}

export async function cycleHttpWorld(app: EntitiesApp) {
    return {
        app,
        repos: app.repos,
        ana: await app.actor(),
        beto: await app.actor(),
        lector: await app.actor(UserRole.READER),
        admin: await app.actor(UserRole.HOUSEHOLD_ADMIN),
    };
}

export type CycleHttpWorld = Awaited<ReturnType<typeof cycleHttpWorld>>;

export async function withCycleWorld(
    run: (world: CycleHttpWorld) => Promise<void>,
    now: Date = CYCLE_NOW,
): Promise<void> {
    const app = await startEntitiesApp({ now: () => now });
    try {
        await run(await cycleHttpWorld(app));
    } finally {
        await app.close();
    }
}
