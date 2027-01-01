import { UnauthenticatedError } from "../../../domain/errors.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type {
    IReleaseNoteRepository,
    PendingReleaseNotes,
} from "../../../domain/repositories/release-note-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";

export const PENDING_RELEASE_NOTES_LIMIT = 10;

export class ListPendingReleaseNotes {
    constructor(
        private readonly notes: Pick<IReleaseNoteRepository, "findSeen" | "findPending">,
        private readonly users: Pick<IUserRepository, "findById">,
    ) {}

    async execute(input: { context: AuthenticatedContext }): Promise<PendingReleaseNotes> {
        assertPermission(input.context.role, Permission.RELEASE_NOTES_READ);
        const user = await this.users.findById(input.context.ownerUserId);
        if (!user || user.isDeleted()) throw new UnauthenticatedError("unauthenticated");
        const seen = await this.notes.findSeen(user.id);
        const after = seen !== null && seen > user.createdAt ? seen : user.createdAt;
        return this.notes.findPending({ after, limit: PENDING_RELEASE_NOTES_LIMIT });
    }
}
