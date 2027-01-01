import { civilToIso } from "../../../domain/civil-date.js";
import type { ReleaseNote, ReleaseNoteChanges } from "../../../domain/entities/release-note.js";
import { ReleaseNoteStatus } from "../../../domain/enums.js";
import { NotFoundError, ReleaseNoteConflictError } from "../../../domain/errors.js";
import { isUuid } from "../../../domain/identifiers.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IReleaseNoteRepository } from "../../../domain/repositories/release-note-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { logReleaseNoteChange, type ReleaseNoteAction } from "./release-note-log.js";

export interface UpdateReleaseNoteDependencies {
    notes: Pick<IReleaseNoteRepository, "findByIdForUpdate" | "findByDate" | "save">;
    unitOfWork: UnitOfWork;
    now: () => Date;
}

function actionsOf(before: ReleaseNote, after: ReleaseNote): ReleaseNoteAction[] {
    const actions: ReleaseNoteAction[] = [];
    const edited =
        civilToIso(before.date) !== civilToIso(after.date) ||
        before.text !== after.text ||
        before.announce !== after.announce;
    if (edited) actions.push("updated");
    if (before.status !== after.status) {
        actions.push(after.status === ReleaseNoteStatus.PUBLISHED ? "published" : "withdrawn");
    }
    return actions;
}

export class UpdateReleaseNote {
    constructor(private readonly deps: UpdateReleaseNoteDependencies) {}

    async execute(input: {
        context: AuthenticatedContext;
        noteId: string;
        changes: ReleaseNoteChanges;
    }): Promise<ReleaseNote> {
        assertPermission(input.context.role, Permission.RELEASE_NOTES_MANAGE);
        if (!isUuid(input.noteId)) throw new NotFoundError("release note not found");
        const { before, after } = await this.deps.unitOfWork.run(async () => {
            const current = await this.deps.notes.findByIdForUpdate(input.noteId);
            if (!current) throw new NotFoundError("release note not found");
            const updated = current.apply(input.changes, this.deps.now());
            if (updated === current) return { before: current, after: current };
            const holder = await this.deps.notes.findByDate(updated.date);
            if (holder && holder.id !== updated.id) throw new ReleaseNoteConflictError("date_taken");
            await this.deps.notes.save(updated);
            return { before: current, after: updated };
        });
        for (const action of actionsOf(before, after)) logReleaseNoteChange(input.context, after, action);
        return after;
    }
}
