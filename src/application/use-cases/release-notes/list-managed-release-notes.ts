import type { ReleaseNote } from "../../../domain/entities/release-note.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { Page } from "../../../domain/repositories/pagination.js";
import type {
    IReleaseNoteRepository,
    ReleaseNoteSearchQuery,
} from "../../../domain/repositories/release-note-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class ListManagedReleaseNotes {
    constructor(private readonly notes: Pick<IReleaseNoteRepository, "search">) {}

    async execute(input: { context: AuthenticatedContext; query: ReleaseNoteSearchQuery }): Promise<Page<ReleaseNote>> {
        assertPermission(input.context.role, Permission.RELEASE_NOTES_MANAGE);
        return this.notes.search(input.query);
    }
}
