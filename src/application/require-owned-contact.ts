import type { Contact } from "../domain/entities/contact.js";
import { NotFoundError } from "../domain/errors.js";
import type { IContactRepository } from "../domain/repositories/contact-repository.js";

// Un contacto ajeno y uno inexistente son indistinguibles para quien pregunta.
export async function requireOwnedContact(
    contactRepository: IContactRepository,
    contactId: string,
    ownerUserId: string,
): Promise<Contact> {
    const contact = await contactRepository.findById(contactId);
    if (contact?.ownerUserId !== ownerUserId.toLowerCase()) {
        throw new NotFoundError("contact not found");
    }
    return contact;
}
