import { NotFoundError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { INotificationRepository } from "../../../domain/repositories/notification-repository.js";
import type { IReleaseNoteRepository } from "../../../domain/repositories/release-note-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { logReleaseNoteChange } from "./release-note-log.js";

export interface DeleteReleaseNoteDependencies {
    notes: Pick<IReleaseNoteRepository, "findByIdForUpdate" | "delete">;
    notifications: Pick<INotificationRepository, "deleteByReleaseNote">;
    unitOfWork: UnitOfWork;
}

export class DeleteReleaseNote {
    constructor(private readonly deps: DeleteReleaseNoteDependencies) {}

    async execute(input: { context: AuthenticatedContext; noteId: string }): Promise<void> {
        assertPermission(input.context.role, Permission.RELEASE_NOTES_MANAGE);
        if (!isUuid(input.noteId)) throw new NotFoundError("release note not found");
        const deleted = await this.deps.unitOfWork.run(async () => {
            const current = await this.deps.notes.findByIdForUpdate(input.noteId);
            if (!current) throw new NotFoundError("release note not found");
            current.assertDeletable();
            await this.deps.notifications.deleteByReleaseNote(current.id);
            await this.deps.notes.delete(current.id);
            return current;
        });
        logReleaseNoteChange(input.context, deleted, "deleted");
    }
}
