import { randomUUID } from "node:crypto";
import type { CivilDate } from "../../../domain/civil-date.js";
import { ReleaseNote } from "../../../domain/entities/release-note.js";
import { ReleaseNoteConflictError } from "../../../domain/errors.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { IReleaseNoteRepository } from "../../../domain/repositories/release-note-repository.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { logReleaseNoteChange } from "./release-note-log.js";

export interface CreateReleaseNoteDependencies {
    notes: Pick<IReleaseNoteRepository, "findByDate" | "create">;
    unitOfWork: UnitOfWork;
    now: () => Date;
}

export class CreateReleaseNote {
    constructor(private readonly deps: CreateReleaseNoteDependencies) {}

    async execute(input: {
        context: AuthenticatedContext;
        date: CivilDate;
        text: string;
        announce?: boolean;
    }): Promise<ReleaseNote> {
        assertPermission(input.context.role, Permission.RELEASE_NOTES_MANAGE);
        const note = await this.deps.unitOfWork.run(async () => {
            if (await this.deps.notes.findByDate(input.date)) throw new ReleaseNoteConflictError("date_taken");
            const created = ReleaseNote.create({
                id: randomUUID(),
                date: input.date,
                text: input.text,
                announce: input.announce,
                now: this.deps.now(),
            });
            await this.deps.notes.create(created);
            return created;
        });
        logReleaseNoteChange(input.context, note, "created");
        return note;
    }
}
