import { randomUUID } from "node:crypto";
import { Notification } from "../../../domain/entities/notification.js";
import type { INotificationRepository } from "../../../domain/repositories/notification-repository.js";
import type { IReleaseNoteRepository } from "../../../domain/repositories/release-note-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { log } from "../../logging/logger.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export interface MaterializeReleaseNotificationsDependencies {
    notes: Pick<IReleaseNoteRepository, "findUnnotified">;
    notifications: Pick<INotificationRepository, "createMany">;
    users: Pick<IUserRepository, "findById" | "findByIdForUpdate">;
    unitOfWork: UnitOfWork;
}

export class MaterializeReleaseNotifications {
    constructor(private readonly deps: MaterializeReleaseNotificationsDependencies) {}

    // Nunca rechaza: la bandeja responde con lo que ya tiene y la siguiente consulta reintenta.
    async execute(userId: string): Promise<void> {
        try {
            await this.createMissing(userId);
        } catch (error) {
            log.error("release_note_notification_failed", {
                userId,
                error: error instanceof Error ? error.name : "unknown",
            });
        }
    }

    private async createMissing(userId: string): Promise<void> {
        const { notes, notifications, users, unitOfWork } = this.deps;
        const user = await users.findById(userId);
        if (!user || user.isDeleted()) return;
        // Sin nada pendiente, que es lo habitual, no se abre transacción ni se bloquea la cuenta.
        if ((await notes.findUnnotified(user.id, user.createdAt)).length === 0) return;
        await unitOfWork.run(async () => {
            // El bloqueo de la cuenta cierra la carrera con su borrado; entre dos consultas decide el índice único.
            const locked = await users.findByIdForUpdate(user.id);
            if (!locked || locked.isDeleted()) return;
            const missing = await notes.findUnnotified(locked.id, locked.createdAt);
            await notifications.createMany(
                missing.flatMap((note) =>
                    note.firstPublishedAt === null
                        ? []
                        : [
                              Notification.createForReleaseNote({
                                  id: randomUUID(),
                                  userId: locked.id,
                                  releaseNoteId: note.id,
                                  publishedAt: note.firstPublishedAt,
                              }),
                          ],
                ),
            );
        });
    }
}
