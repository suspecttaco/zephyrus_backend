import type { Contact } from "../entities/contact.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

export type ContactSortField = "name" | "createdAt";

export interface ContactSearchQuery extends PageQuery, SortQuery<ContactSortField> {
    ownerUserId: string;
    archived?: boolean;
    // Subcadena de nombre o correo, sin distinguir mayúsculas ni acentos (la ñ sí se distingue).
    text?: string;
}

export interface ContactCounts {
    active: number;
    total: number;
}

export interface IContactRepository {
    findById(id: string): Promise<Contact | null>;
    findByEmail(ownerUserId: string, email: string): Promise<Contact | null>;
    findActiveByNormalizedName(ownerUserId: string, normalizedName: string): Promise<Contact | null>;
    search(query: ContactSearchQuery): Promise<Page<Contact>>;
    save(contact: Contact): Promise<void>;
    delete(id: string): Promise<void>;
    deleteByUser(ownerUserId: string): Promise<void>;
    countByOwner(ownerUserId: string): Promise<ContactCounts>;
    // Serializa las altas y restauraciones de un dueño hasta confirmar la unidad de trabajo.
    lockOwner(ownerUserId: string): Promise<void>;
}
