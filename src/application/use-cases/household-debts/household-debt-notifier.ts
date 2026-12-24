import { randomUUID } from "node:crypto";
import type { HouseholdDebt } from "../../../domain/entities/household-debt.js";
import { Notification } from "../../../domain/entities/notification.js";
import { NotificationType } from "../../../domain/enums.js";
import type { HouseholdDebtNotificationType } from "../../../domain/enums.js";
import { householdDebtMessage } from "../../../domain/notification-message.js";
import type { INotificationRepository } from "../../../domain/repositories/notification-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";

export type HouseholdDebtFact =
    "created" | "collected" | "disputed" | "dispute_withdrawn" | "dispute_resolved" | "cancelled" | "settled";

const TYPE_BY_FACT: Readonly<Record<HouseholdDebtFact, HouseholdDebtNotificationType>> = {
    created: NotificationType.HOUSEHOLD_DEBT_CREATED,
    collected: NotificationType.HOUSEHOLD_DEBT_COLLECTED,
    disputed: NotificationType.HOUSEHOLD_DEBT_DISPUTED,
    dispute_withdrawn: NotificationType.HOUSEHOLD_DEBT_DISPUTE_WITHDRAWN,
    dispute_resolved: NotificationType.HOUSEHOLD_DEBT_DISPUTE_RESOLVED,
    cancelled: NotificationType.HOUSEHOLD_DEBT_CANCELLED,
    settled: NotificationType.HOUSEHOLD_DEBT_SETTLED,
};

// Hechos que hace el deudor: solo el acreedor debe enterarse.
const DEBTOR_FACTS: ReadonlySet<HouseholdDebtFact> = new Set(["disputed", "dispute_withdrawn"]);

export interface HouseholdDebtNotice {
    debt: HouseholdDebt;
    actorId: string;
    fact: HouseholdDebtFact;
    amountInCents: number;
    at: Date;
    // Distingue ocurrencias del mismo hecho (cada cobro, cada disputa): con el usuario forma la clave de origen única.
    occurrence?: string;
}

const UNKNOWN_NAME = "Un miembro del hogar";

export class HouseholdDebtNotifier {
    constructor(
        private readonly notifications: INotificationRepository,
        private readonly users: Pick<IUserRepository, "findById">,
    ) {}

    // Debe correr dentro de la misma unidad de trabajo que el hecho. Nunca notifica al actor; si un gestor actúa por el
    // acreedor se avisa a las dos partes.
    async notify(notice: HouseholdDebtNotice): Promise<void> {
        const { debt, fact } = notice;
        const actor = notice.actorId.toLowerCase();
        const recipients = (
            DEBTOR_FACTS.has(fact) ? [debt.creditorUserId] : [debt.debtorUserId, debt.creditorUserId]
        ).filter((userId) => userId !== actor);
        if (recipients.length === 0) return;
        const names = new Map<string, string>();
        const gone = new Set<string>();
        for (const userId of [debt.creditorUserId, debt.debtorUserId]) {
            const user = await this.users.findById(userId);
            names.set(userId, user?.name ?? UNKNOWN_NAME);
            if (user?.isDeleted()) gone.add(userId);
        }
        const type = TYPE_BY_FACT[fact];
        const originKey = notice.occurrence === undefined ? fact : `${fact}:${notice.occurrence}`;
        await this.notifications.createMany(
            recipients
                .filter((userId) => !gone.has(userId))
                .map((userId) => {
                    const counterpart = userId === debt.debtorUserId ? debt.creditorUserId : debt.debtorUserId;
                    return Notification.createForHouseholdDebt({
                        id: randomUUID(),
                        userId,
                        type,
                        householdDebtId: debt.id,
                        groupId: debt.groupId,
                        actorUserId: actor,
                        originKey,
                        amountInCents: notice.amountInCents,
                        message: householdDebtMessage(
                            type,
                            names.get(counterpart) ?? UNKNOWN_NAME,
                            notice.amountInCents,
                        ),
                        createdAt: notice.at,
                    });
                }),
        );
    }
}
