import { FieldValidationError, UnauthenticatedError } from "../../../domain/errors.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IReleaseNoteRepository } from "../../../domain/repositories/release-note-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export interface MarkReleaseNotesSeenDependencies {
    notes: Pick<IReleaseNoteRepository, "advanceSeen">;
    users: Pick<IUserRepository, "findByIdForUpdate">;
    unitOfWork: UnitOfWork;
    now: () => Date;
}

export class MarkReleaseNotesSeen {
    constructor(private readonly deps: MarkReleaseNotesSeenDependencies) {}

    async execute(input: { context: AuthenticatedContext; through: Date }): Promise<void> {
        assertPermission(input.context.role, Permission.RELEASE_NOTES_READ);
        await this.deps.unitOfWork.run(async () => {
            const user = await this.deps.users.findByIdForUpdate(input.context.ownerUserId);
            if (!user || user.isDeleted()) throw new UnauthenticatedError("unauthenticated");
            if (input.through > this.deps.now()) {
                throw new FieldValidationError("through", "Must not be in the future.");
            }
            await this.deps.notes.advanceSeen(user.id, input.through);
        });
    }
}
