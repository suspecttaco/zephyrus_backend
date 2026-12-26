import { normalizeContactName, type Contact } from "../../domain/entities/contact.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type {
    ContactCounts,
    ContactSearchQuery,
    ContactSortField,
    IContactRepository,
} from "../../domain/repositories/contact-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { accentInsensitiveMatcher } from "../../domain/search-text.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { attempt, paginate, sortedBy } from "./paginate.js";

const SORT_KEYS: Readonly<Record<ContactSortField, (contact: Contact) => string | number>> = {
    name: (contact) => contact.name,
    createdAt: (contact) => contact.createdAt.getTime(),
};

export class InMemoryContactRepository implements IContactRepository, SnapshotCapable {
    // Contact es inmutable: guardar y entregar la misma instancia no permite alterar lo almacenado.
    private readonly store = new MemoryStore<Contact>();

    findById(id: string): Promise<Contact | null> {
        return Promise.resolve(this.store.get(id.toLowerCase()) ?? null);
    }

    findByEmail(ownerUserId: string, email: string): Promise<Contact | null> {
        const wanted = email.toLowerCase();
        const owner = ownerUserId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .find((contact) => contact.ownerUserId === owner && contact.email?.toString() === wanted) ?? null,
        );
    }

    findActiveByNormalizedName(ownerUserId: string, normalizedName: string): Promise<Contact | null> {
        const owner = ownerUserId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .find(
                    (contact) =>
                        contact.ownerUserId === owner &&
                        !contact.isArchived &&
                        contact.normalizedName === normalizedName,
                ) ?? null,
        );
    }

    search(query: ContactSearchQuery): Promise<Page<Contact>> {
        const owner = query.ownerUserId.toLowerCase();
        const matches =
            query.text === undefined ? undefined : accentInsensitiveMatcher(normalizeContactName(query.text));
        const matching = this.store
            .values()
            .filter((contact) => {
                if (contact.ownerUserId !== owner) return false;
                if (query.archived !== undefined && contact.isArchived !== query.archived) return false;
                if (matches === undefined) return true;
                return matches(contact.normalizedName) || matches(contact.email?.toString() ?? "");
            })
            // El desempate por id sigue la dirección del orden, como el segundo criterio de PostgreSQL.
            .sort((a, b) => (a.id < b.id ? -1 : 1));
        const sorted = sortedBy(matching, SORT_KEYS[query.sortBy ?? "name"], query.order ?? "asc");
        return Promise.resolve(paginate(sorted, query));
    }

    save(contact: Contact): Promise<void> {
        return attempt(() => {
            this.assertUnique(contact);
            this.store.set(contact.id, contact);
        });
    }

    delete(id: string): Promise<void> {
        this.store.remove(id.toLowerCase());
        return Promise.resolve();
    }

    deleteByUser(ownerUserId: string): Promise<void> {
        const owner = ownerUserId.toLowerCase();
        for (const contact of this.store.values()) if (contact.ownerUserId === owner) this.store.remove(contact.id);
        return Promise.resolve();
    }

    countByOwner(ownerUserId: string): Promise<ContactCounts> {
        const owner = ownerUserId.toLowerCase();
        const own = this.store.values().filter((contact) => contact.ownerUserId === owner);
        return Promise.resolve({ active: own.filter((contact) => !contact.isArchived).length, total: own.length });
    }

    // La exclusión la da MemoryUnitOfWork, que ejecuta una transacción a la vez.
    lockOwner(): Promise<void> {
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }

    private assertUnique(contact: Contact): void {
        for (const other of this.store.values()) {
            if (other.id === contact.id || other.ownerUserId !== contact.ownerUserId) continue;
            const sameEmail = contact.email !== null && other.email?.toString() === contact.email.toString();
            const sameActiveName =
                !contact.isArchived && !other.isArchived && other.normalizedName === contact.normalizedName;
            if (sameEmail || sameActiveName) throw new UniqueConstraintViolationError("unique constraint violated");
        }
    }
}
