import type { Contact } from "../../../domain/entities/contact.js";
import { BusinessConflictError } from "../../../domain/errors.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";

export const MAX_ACTIVE_CONTACTS = DEFAULT_RESOURCE_LIMITS.contacts_active;
export const MAX_TOTAL_CONTACTS = DEFAULT_RESOURCE_LIMITS.contacts_total;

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

export async function assertActiveCapacity(
    contacts: IContactRepository,
    ownerUserId: string,
    limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
): Promise<void> {
    const { active } = await contacts.countByOwner(ownerUserId);
    assertWithinLimit("contacts_active", active, limits);
}

export async function assertTotalCapacity(
    contacts: IContactRepository,
    ownerUserId: string,
    limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
): Promise<void> {
    const { active, total } = await contacts.countByOwner(ownerUserId);
    assertWithinLimit("contacts_active", active, limits);
    assertWithinLimit("contacts_total", total, limits);
}
