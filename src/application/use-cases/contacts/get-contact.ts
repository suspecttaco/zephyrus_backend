import type { Contact } from "../../../domain/entities/contact.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";
import { requireOwnedContact } from "../../require-owned-contact.js";
import type { RequestContext } from "../../request-context.js";

export class GetContact {
    constructor(private readonly contacts: IContactRepository) {}

    execute(input: { contactId: string; context: RequestContext }): Promise<Contact> {
        return requireOwnedContact(this.contacts, input.contactId, input.context.ownerUserId);
    }
}
