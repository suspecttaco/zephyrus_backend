import type { Request, Response } from "express";
import type { ArchiveContact } from "../../application/use-cases/contacts/archive-contact.js";
import type { CreateContact } from "../../application/use-cases/contacts/create-contact.js";
import type { DeleteContact } from "../../application/use-cases/contacts/delete-contact.js";
import type { GetContact } from "../../application/use-cases/contacts/get-contact.js";
import type { ListContacts } from "../../application/use-cases/contacts/list-contacts.js";
import type { RestoreContact } from "../../application/use-cases/contacts/restore-contact.js";
import type { UpdateContact } from "../../application/use-cases/contacts/update-contact.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import { routeParams } from "../route-params.js";
import {
    contactListQuerySchema,
    contactStateSchema,
    createContactSchema,
    updateContactSchema,
} from "../schemas/contact-schemas.js";
import { idParams } from "../schemas/param-schemas.js";
import { serializeContact, serializePage } from "../serializers.js";

export interface ContactsControllerDependencies {
    listContacts: ListContacts;
    getContact: GetContact;
    createContact: CreateContact;
    updateContact: UpdateContact;
    archiveContact: ArchiveContact;
    restoreContact: RestoreContact;
    deleteContact: DeleteContact;
}

export class ContactsController {
    constructor(private readonly deps: ContactsControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { page, limit, sortBy, order, estado, buscar } = parseSearchQuery(contactListQuerySchema, req.query);
        const result = await this.deps.listContacts.execute({
            context,
            query: { page, limit, sortBy, order, archived: estado === "ARCHIVED", text: buscar },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeContact));
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const contact = await this.deps.getContact.execute({
            contactId: routeParams(idParams, req).id,
            context: getAuthenticatedContext(req),
        });
        res.status(200).json(serializeContact(contact));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createContactSchema, req.body);
        const contact = await this.deps.createContact.execute({ context, name: body.name, email: body.email });
        res.status(201).json(serializeContact(contact));
    });

    update = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const changes = parseBody(updateContactSchema, req.body);
        const contact = await this.deps.updateContact.execute({
            contactId: routeParams(idParams, req).id,
            context,
            changes,
        });
        res.status(200).json(serializeContact(contact));
    });

    archive = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        parseBody(contactStateSchema, req.body ?? {});
        const contact = await this.deps.archiveContact.execute({ contactId: routeParams(idParams, req).id, context });
        res.status(200).json(serializeContact(contact));
    });

    restore = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        parseBody(contactStateSchema, req.body ?? {});
        const contact = await this.deps.restoreContact.execute({ contactId: routeParams(idParams, req).id, context });
        res.status(200).json(serializeContact(contact));
    });

    remove = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        await this.deps.deleteContact.execute({ contactId: routeParams(idParams, req).id, context });
        res.status(204).end();
    });
}
