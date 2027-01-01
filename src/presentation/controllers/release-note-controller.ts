import type { Request, Response } from "express";
import type { CreateReleaseNote } from "../../application/use-cases/release-notes/create-release-note.js";
import type { DeleteReleaseNote } from "../../application/use-cases/release-notes/delete-release-note.js";
import type { ListManagedReleaseNotes } from "../../application/use-cases/release-notes/list-managed-release-notes.js";
import type { ListPendingReleaseNotes } from "../../application/use-cases/release-notes/list-pending-release-notes.js";
import type { ListReleaseNotes } from "../../application/use-cases/release-notes/list-release-notes.js";
import type { MarkReleaseNotesSeen } from "../../application/use-cases/release-notes/mark-release-notes-seen.js";
import type { UpdateReleaseNote } from "../../application/use-cases/release-notes/update-release-note.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";
import {
    createReleaseNoteSchema,
    managedReleaseNoteListQuerySchema,
    releaseNoteListQuerySchema,
    releaseNotesSeenSchema,
    updateReleaseNoteSchema,
} from "../schemas/release-note-schemas.js";
import {
    serializeManagedReleaseNote,
    serializePage,
    serializePendingReleaseNotes,
    serializeReleaseNote,
} from "../serializers.js";

export interface ReleaseNoteControllerDependencies {
    listReleaseNotes: ListReleaseNotes;
    listPendingReleaseNotes: ListPendingReleaseNotes;
    markReleaseNotesSeen: MarkReleaseNotesSeen;
    listManagedReleaseNotes: ListManagedReleaseNotes;
    createReleaseNote: CreateReleaseNote;
    updateReleaseNote: UpdateReleaseNote;
    deleteReleaseNote: DeleteReleaseNote;
}

export class ReleaseNoteController {
    constructor(private readonly deps: ReleaseNoteControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { page, limit, order } = parseSearchQuery(releaseNoteListQuerySchema, req.query);
        const result = await this.deps.listReleaseNotes.execute({ context, query: { page, limit, order } });
        res.status(200).json(serializePage(result, { page, limit }, serializeReleaseNote));
    });

    pending = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const result = await this.deps.listPendingReleaseNotes.execute({ context });
        res.status(200).json(serializePendingReleaseNotes(result));
    });

    markSeen = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { through } = parseBody(releaseNotesSeenSchema, req.body);
        await this.deps.markReleaseNotesSeen.execute({ context, through });
        res.status(204).end();
    });

    listManaged = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { page, limit, order, estado } = parseSearchQuery(managedReleaseNoteListQuerySchema, req.query);
        const result = await this.deps.listManagedReleaseNotes.execute({
            context,
            query: { page, limit, order, status: estado },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeManagedReleaseNote));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createReleaseNoteSchema, req.body);
        const note = await this.deps.createReleaseNote.execute({ ...body, context });
        res.status(201).json(serializeManagedReleaseNote(note));
    });

    update = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const changes = parseBody(updateReleaseNoteSchema, req.body);
        const note = await this.deps.updateReleaseNote.execute({
            context,
            noteId: routeParams(idParams, req).id,
            changes,
        });
        res.status(200).json(serializeManagedReleaseNote(note));
    });

    remove = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        await this.deps.deleteReleaseNote.execute({ context, noteId: routeParams(idParams, req).id });
        res.status(204).end();
    });
}
