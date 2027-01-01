import { civilToIso } from "../../../domain/civil-date.js";
import type { ReleaseNote } from "../../../domain/entities/release-note.js";
import { log } from "../../logging/logger.js";
import type { AuthenticatedContext } from "../../request-context.js";

export type ReleaseNoteAction = "created" | "updated" | "published" | "withdrawn" | "deleted";

// Sin el texto: la línea solo identifica quién hizo qué sobre qué entrada.
export function logReleaseNoteChange(
    context: AuthenticatedContext,
    note: ReleaseNote,
    action: ReleaseNoteAction,
): void {
    log.info("release_note_changed", {
        adminId: context.ownerUserId,
        releaseNoteId: note.id,
        date: civilToIso(note.date),
        action,
    });
}
