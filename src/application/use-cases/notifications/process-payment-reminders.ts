import { randomUUID } from "node:crypto";
import type { CivilDate } from "../../../domain/civil-date.js";
import { parseCivilIso } from "../../../domain/civil-date.js";
import type { HouseholdDebt } from "../../../domain/entities/household-debt.js";
import { Notification } from "../../../domain/entities/notification.js";
import type { ReminderSettings } from "../../../domain/entities/user-preferences.js";
import { AccountType } from "../../../domain/enums.js";
import { isUuid } from "../../../domain/identifiers.js";
import {
    cardPaymentReminder,
    householdDebtReminder,
    installmentChargeReminders,
    isWithinLead,
    personalDebtReminder,
    recurringPaymentReminder,
    type ReminderCandidate,
    type ReminderWindow,
} from "../../../domain/payment-reminders.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IHouseholdDebtRepository } from "../../../domain/repositories/household-debt-repository.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../../../domain/repositories/movement-repository.js";
import type { INotificationRepository } from "../../../domain/repositories/notification-repository.js";
import type { IRecurringPaymentRepository } from "../../../domain/repositories/recurring-payment-repository.js";
import type { IUserPreferencesRepository } from "../../../domain/repositories/user-preferences-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { todayIn } from "../../business-date.js";
import { ack, nack } from "../../job-queue.js";
import type { JobHandler, JobResult } from "../../job-queue.js";
import { log, type Logger } from "../../logging/logger.js";
import { hasStatementCycle, loadStatementActivity, MAX_STATEMENT_MOVEMENTS } from "../../statement-activity.js";
import { statementInfo } from "../../statement-info.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { withNextDueDates } from "../recurring-payments/recurring-payment-rules.js";

export interface PaymentReminderDeps {
    users: Pick<IUserRepository, "findById" | "findByIdForUpdate" | "findByIds">;
    accounts: Pick<IAccountRepository, "findByUser">;
    movements: Pick<IMovementRepository, "findByAccountsInBand">;
    purchases: Pick<IInstallmentPurchaseRepository, "findActiveByAccounts">;
    recurringPayments: Pick<IRecurringPaymentRepository, "findAllByUser" | "findConfirmedOccurrences">;
    notifications: Pick<INotificationRepository, "createMany">;
    personalDebts: Pick<IPersonalDebtRepository, "findActiveByCreditor">;
    contacts: Pick<IContactRepository, "findById">;
    householdDebts: Pick<IHouseholdDebtRepository, "findOpenInvolving">;
    memberships: Pick<IGroupMembershipRepository, "findByUser">;
    groups: Pick<IGroupRepository, "findById" | "lockForUpdate">;
    preferences: Pick<IUserPreferencesRepository, "findByUser">;
    zones: TimeZoneResolver;
    unitOfWork: UnitOfWork;
    now?: () => Date;
    ids?: () => string;
    logger?: Logger;
    maxStatementMovements?: number;
}

interface Subject {
    userId: string;
    zone: string;
    window: ReminderWindow;
    settings: ReminderSettings;
}

async function cardReminders(deps: PaymentReminderDeps, subject: Subject): Promise<ReminderCandidate[]> {
    const { userId, zone, window, settings } = subject;
    if (!settings.cardPaymentReminders && !settings.installmentChargeReminders) return [];
    const accounts = await deps.accounts.findByUser(userId);
    const found: ReminderCandidate[] = [];

    if (settings.cardPaymentReminders) {
        const cards = accounts.filter(hasStatementCycle).filter((card) => card.paymentDueDays !== null);
        const activity = await loadStatementActivity(
            deps.movements,
            cards,
            window.today,
            zone,
            deps.maxStatementMovements ?? MAX_STATEMENT_MOVEMENTS,
        );
        if (activity === null) {
            (deps.logger ?? log).warn("payment_reminder_skipped", { userId, reason: "statement_overflow" });
        } else {
            for (const card of cards) {
                const info = statementInfo(card, window.today, activity.get(card.id));
                const dueDate: CivilDate | null =
                    info.statementDueDate === null ? null : parseCivilIso(info.statementDueDate);
                if (dueDate === null || info.payableInCents === null) continue;
                const reminder = cardPaymentReminder(window, card, {
                    dueDate,
                    payableInCents: info.payableInCents,
                });
                if (reminder) found.push(reminder);
            }
        }
    }

    // Las tarjetas con día de corte ya quedan cubiertas por los avisos de corte y de fecha límite.
    if (settings.installmentChargeReminders) {
        const cards = accounts.filter((account) => account.type === AccountType.CREDIT && account.cutOffDay === null);
        if (cards.length > 0) {
            const purchases = await deps.purchases.findActiveByAccounts(cards.map((card) => card.id));
            for (const card of cards) found.push(...installmentChargeReminders(window, card, purchases));
        }
    }
    return found;
}

async function recurringReminders(deps: PaymentReminderDeps, subject: Subject): Promise<ReminderCandidate[]> {
    const { userId, window, settings } = subject;
    if (!settings.recurringPaymentReminders) return [];
    const payments = await deps.recurringPayments.findAllByUser(userId);
    const views = await withNextDueDates(deps.recurringPayments, payments, window.today);
    return views.flatMap(({ payment, nextDueDate }) => {
        const reminder = recurringPaymentReminder(
            window,
            {
                id: payment.id,
                name: payment.name,
                accountId: payment.accountId,
                amountInCents: payment.amount.amountInCents,
            },
            nextDueDate,
        );
        return reminder ?? [];
    });
}

async function personalDebtReminders(deps: PaymentReminderDeps, subject: Subject): Promise<ReminderCandidate[]> {
    const { userId, window, settings } = subject;
    if (!settings.debtReminders) return [];
    const debts = await deps.personalDebts.findActiveByCreditor(userId);
    const found: ReminderCandidate[] = [];
    for (const debt of debts) {
        // El nombre solo se lee para las que van a avisar: un acreedor puede tener cientos.
        if (debt.dueDate === null || !isWithinLead(window.today, debt.dueDate, window.leadDays)) continue;
        const contact = await deps.contacts.findById(debt.contactId);
        const reminder = contact ? personalDebtReminder(window, debt, contact.name) : null;
        if (reminder) found.push(reminder);
    }
    return found;
}

function dueHouseholdDebts(debts: readonly HouseholdDebt[], window: ReminderWindow): HouseholdDebt[] {
    return debts.filter(
        (debt) => debt.isActive && debt.dueDate !== null && isWithinLead(window.today, debt.dueDate, window.leadDays),
    );
}

// En orden de id: el mismo en que el borrado de cuenta bloquea los hogares.
async function householdsWithDueDebts(deps: PaymentReminderDeps, subject: Subject): Promise<string[]> {
    const { userId, window, settings } = subject;
    if (!settings.debtReminders) return [];
    const found: string[] = [];
    for (const { groupId } of await deps.memberships.findByUser(userId)) {
        const debts = await deps.householdDebts.findOpenInvolving(groupId, userId);
        if (dueHouseholdDebts(debts, window).length > 0) found.push(groupId);
    }
    return found.sort();
}

// Corre con los hogares bloqueados: ni una transición ni un borrado de cuenta cambian deudas o nombres a medias.
async function householdDebtReminders(
    deps: PaymentReminderDeps,
    subject: Subject,
    groupIds: readonly string[],
): Promise<ReminderCandidate[]> {
    const { userId, window } = subject;
    const debts: HouseholdDebt[] = [];
    for (const groupId of groupIds) {
        const group = await deps.groups.findById(groupId);
        if (!group || group.isDeleted()) continue;
        debts.push(...dueHouseholdDebts(await deps.householdDebts.findOpenInvolving(groupId, userId), window));
    }
    const counterpartOf = (debt: HouseholdDebt) =>
        debt.debtorUserId === userId ? debt.creditorUserId : debt.debtorUserId;
    const users = await deps.users.findByIds([...new Set(debts.map(counterpartOf))]);
    const names = new Map(users.map((user) => [user.id, user.name]));
    return debts.flatMap((debt) => {
        const name = names.get(counterpartOf(debt));
        return (name === undefined ? null : householdDebtReminder(window, debt, userId, name)) ?? [];
    });
}

// Sin el mensaje: el del driver puede traer datos o la URL de conexión.
function causeOf(error: unknown): Record<string, unknown> {
    if (!(error instanceof Error)) return { error: "unknown" };
    const driver = (error.cause ?? {}) as { sqlState?: unknown; constraint?: unknown };
    return { error: error.constructor.name, sqlState: driver.sqlState, constraint: driver.constraint };
}

// Idempotente por la unicidad (usuario, clave de origen): repetir el trabajo o correrlo en dos procesos no duplica.
export function createPaymentReminderHandler(deps: PaymentReminderDeps): JobHandler {
    const now = deps.now ?? (() => new Date());
    const ids = deps.ids ?? randomUUID;
    const remind = async (userId: string): Promise<JobResult> => {
        const user = await deps.users.findById(userId);
        if (!user || user.isDeleted()) return ack();

        const instant = now();
        const zone = await deps.zones.forUser(user.id);
        const settings = (await deps.preferences.findByUser(user.id)).reminderSettings();
        const subject: Subject = {
            userId: user.id,
            zone,
            settings,
            window: { today: todayIn(instant, zone), leadDays: settings.reminderLeadDays },
        };
        const own = [
            ...(await cardReminders(deps, subject)),
            ...(await recurringReminders(deps, subject)),
            ...(await personalDebtReminders(deps, subject)),
        ];
        const groupIds = await householdsWithDueDebts(deps, subject);
        if (own.length === 0 && groupIds.length === 0) return ack();

        await deps.unitOfWork.run(async () => {
            // Hogares y después usuario, como el borrado de cuenta y las transiciones de deuda: en otro orden, las
            // claves foráneas del aviso se interbloquean con ellos.
            for (const groupId of groupIds) await deps.groups.lockForUpdate(groupId);
            // Con este bloqueo, o el aviso se borra con la cuenta o no llega a crearse.
            const locked = await deps.users.findByIdForUpdate(user.id);
            if (!locked || locked.isDeleted()) return;
            const candidates = [...own, ...(await householdDebtReminders(deps, subject, groupIds))];
            await deps.notifications.createMany(
                candidates.map((candidate) =>
                    Notification.createPaymentReminder({
                        ...candidate,
                        id: ids(),
                        userId: locked.id,
                        createdAt: instant,
                    }),
                ),
            );
        });
        return ack();
    };
    return async (job) => {
        const { userId } = job.data;
        if (typeof userId !== "string" || !isUuid(userId)) return nack("invalid payload", { retry: false });
        try {
            return await remind(userId);
        } catch (error) {
            if (job.attempt < job.maxAttempts) throw error;
            // Un trabajo fallido conserva su jobId todo el día y el usuario quedaría sin revisar; el siguiente barrido
            // es el reintento.
            (deps.logger ?? log).warn("payment_reminder_skipped", {
                userId,
                reason: "attempts_exhausted",
                ...causeOf(error),
            });
            return ack();
        }
    };
}
