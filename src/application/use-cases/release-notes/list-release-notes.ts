import type { ReleaseNote } from "../../../domain/entities/release-note.js";
import { ReleaseNoteStatus } from "../../../domain/enums.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { Page, PageQuery, SortDirection } from "../../../domain/repositories/pagination.js";
import type { IReleaseNoteRepository } from "../../../domain/repositories/release-note-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class ListReleaseNotes {
    constructor(private readonly notes: Pick<IReleaseNoteRepository, "search">) {}

    async execute(input: {
        context: AuthenticatedContext;
        query: PageQuery & { order?: SortDirection };
    }): Promise<Page<ReleaseNote>> {
        assertPermission(input.context.role, Permission.RELEASE_NOTES_READ);
        return this.notes.search({ ...input.query, status: ReleaseNoteStatus.PUBLISHED });
    }
}
