import { randomUUID } from "node:crypto";
import { Notification } from "../../../domain/entities/notification.js";
import { DomainValidationError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { notificationMessage } from "../../../domain/notification-message.js";
import { notificationRecipients } from "../../../domain/notification-recipients.js";
import { notificationTypeFor } from "../../../domain/notification-type.js";
import type { INotificationRepository } from "../../../domain/repositories/notification-repository.js";
import type { ISettlementHistoryRepository } from "../../../domain/repositories/settlement-history-repository.js";
import type { ISettlementRepository } from "../../../domain/repositories/settlement-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { ack, nack } from "../../job-queue.js";
import type { JobHandler } from "../../job-queue.js";

export interface SettlementNotificationDeps {
    history: ISettlementHistoryRepository;
    settlements: ISettlementRepository;
    notifications: INotificationRepository;
    users: Pick<IUserRepository, "findByIds">;
    ids?: () => string;
}

// Idempotente: la unicidad (entrada, destinatario) del repositorio hace inofensiva cualquier repetición del trabajo
// (redelivery, barrido de recuperación, retryDeadLetter). Un fallo de persistencia se propaga y lo reintenta la cola.
export function createSettlementNotificationHandler(deps: SettlementNotificationDeps): JobHandler {
    const ids = deps.ids ?? randomUUID;
    return async (job) => {
        const historyEntryId = job.data.historyEntryId;
        if (typeof historyEntryId !== "string" || !isUuid(historyEntryId)) {
            return nack("invalid payload", { retry: false });
        }
        const entry = await deps.history.findById(historyEntryId);
        if (!entry) return nack("history entry not found", { retry: false });
        // Una liquidación borrada después igual conserva su historial y sus avisos.
        const settlement = await deps.settlements.findById(entry.settlementId, { includeDeleted: true });
        if (!settlement) return nack("settlement not found", { retry: false });

        let notifications: Notification[];
        try {
            const type = notificationTypeFor(entry.fromStatus, entry.toStatus);
            const message = notificationMessage(type, settlement.amount.amountInCents);
            const recipients = notificationRecipients({
                debtorId: settlement.fromUserId,
                creditorId: settlement.toUserId,
                actorUserId: entry.actorUserId,
            });
            // createdAt es la fecha del hecho, no la del procesamiento: la bandeja conserva el orden de los eventos
            // aunque el worker se retrase o recupere el aviso más tarde.
            notifications = recipients.map((userId) =>
                Notification.create({
                    id: ids(),
                    userId,
                    type,
                    settlementId: settlement.id,
                    groupId: settlement.groupId,
                    historyEntryId: entry.id,
                    actorUserId: entry.actorUserId,
                    amountInCents: settlement.amount.amountInCents,
                    message,
                    createdAt: entry.createdAt,
                }),
            );
        } catch (error) {
            if (error instanceof DomainValidationError) return nack("entry has no notification", { retry: false });
            throw error;
        }
        const users = await deps.users.findByIds(notifications.map((notification) => notification.userId));
        const gone = new Set(users.filter((user) => user.isDeleted()).map((user) => user.id));
        await deps.notifications.createMany(notifications.filter((notification) => !gone.has(notification.userId)));
        return ack();
    };
}
