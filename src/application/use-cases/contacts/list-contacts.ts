import type { Contact } from "../../../domain/entities/contact.js";
import type { ContactSearchQuery, IContactRepository } from "../../../domain/repositories/contact-repository.js";
import type { Page } from "../../../domain/repositories/pagination.js";
import type { RequestContext } from "../../request-context.js";

export class ListContacts {
    constructor(private readonly contacts: IContactRepository) {}

    execute(input: {
        context: RequestContext;
        query: Omit<ContactSearchQuery, "ownerUserId">;
    }): Promise<Page<Contact>> {
        return this.contacts.search({ ...input.query, ownerUserId: input.context.ownerUserId });
    }
}
