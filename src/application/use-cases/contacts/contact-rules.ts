import type { Contact } from "../../../domain/entities/contact.js";
import { BusinessConflictError } from "../../../domain/errors.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";

export const MAX_ACTIVE_CONTACTS = 200;
export const MAX_TOTAL_CONTACTS = 1000;

// Mensajes sin datos de otros contactos: solo dicen qué regla se rompió.
export async function assertUnique(contacts: IContactRepository, contact: Contact): Promise<void> {
    if (contact.email !== null) {
        const sameEmail = await contacts.findByEmail(contact.ownerUserId, contact.email.toString());
        if (sameEmail && sameEmail.id !== contact.id) {
            throw new BusinessConflictError(
                "contact email already exists; restore the archived contact if it is yours",
            );
        }
    }
    if (!contact.isArchived) {
        const sameName = await contacts.findActiveByNormalizedName(contact.ownerUserId, contact.normalizedName);
        if (sameName && sameName.id !== contact.id) {
            throw new BusinessConflictError("contact name already exists");
        }
    }
}

export async function assertActiveCapacity(contacts: IContactRepository, ownerUserId: string): Promise<void> {
    const { active } = await contacts.countByOwner(ownerUserId);
    if (active >= MAX_ACTIVE_CONTACTS) throw new BusinessConflictError("active contact limit reached");
}

export async function assertTotalCapacity(contacts: IContactRepository, ownerUserId: string): Promise<void> {
    const { active, total } = await contacts.countByOwner(ownerUserId);
    if (active >= MAX_ACTIVE_CONTACTS) throw new BusinessConflictError("active contact limit reached");
    if (total >= MAX_TOTAL_CONTACTS) throw new BusinessConflictError("total contact limit reached");
}
