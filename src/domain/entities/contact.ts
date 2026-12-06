import { BusinessConflictError, DomainValidationError } from "../errors.js";
import { Email } from "../value-objects/email.js";

export const CONTACT_NAME_MAX_LENGTH = 100;
export const CONTACT_EMAIL_MAX_LENGTH = 254;

export interface ContactProps {
    id: string;
    ownerUserId: string;
    name: string;
    email: Email | null;
    archivedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

function validName(raw: string): string {
    const name = raw.trim();
    if (name.length < 1 || name.length > CONTACT_NAME_MAX_LENGTH) {
        throw new DomainValidationError("contact name must have between 1 and 100 characters");
    }
    return name;
}

function validEmail(raw: string | null | undefined): Email | null {
    if (raw === null || raw === undefined) return null;
    if (raw.trim().length > CONTACT_EMAIL_MAX_LENGTH) {
        throw new DomainValidationError("contact email is too long");
    }
    return Email.create(raw);
}

// Misma clave que el índice único de nombres activos: sin mayúsculas ni espacios sobrantes.
export function normalizeContactName(name: string): string {
    return name.trim().replace(/\s+/g, " ").toLowerCase();
}

export class Contact {
    readonly id: string;
    readonly ownerUserId: string;
    readonly name: string;
    readonly email: Email | null;
    readonly archivedAt: Date | null;
    readonly createdAt: Date;
    readonly updatedAt: Date;

    private constructor(props: ContactProps) {
        this.id = props.id;
        this.ownerUserId = props.ownerUserId;
        this.name = props.name;
        this.email = props.email;
        this.archivedAt = props.archivedAt;
        this.createdAt = props.createdAt;
        this.updatedAt = props.updatedAt;
    }

    static create(props: {
        id: string;
        ownerUserId: string;
        name: string;
        email?: string | null;
        now?: Date;
    }): Contact {
        const now = props.now ?? new Date();
        return new Contact({
            id: props.id,
            ownerUserId: props.ownerUserId.toLowerCase(),
            name: validName(props.name),
            email: validEmail(props.email),
            archivedAt: null,
            createdAt: now,
            updatedAt: now,
        });
    }

    static restore(props: ContactProps): Contact {
        validName(props.name);
        if (props.updatedAt.getTime() < props.createdAt.getTime()) {
            throw new DomainValidationError("contact update time cannot precede creation");
        }
        if (props.archivedAt !== null && props.archivedAt.getTime() < props.createdAt.getTime()) {
            throw new DomainValidationError("contact archive time cannot precede creation");
        }
        return new Contact(props);
    }

    get isArchived(): boolean {
        return this.archivedAt !== null;
    }

    get normalizedName(): string {
        return normalizeContactName(this.name);
    }

    rename(name: string, now: Date = new Date()): Contact {
        this.assertEditable();
        return new Contact({ ...this.toProps(), name: validName(name), updatedAt: now });
    }

    changeEmail(email: string | null, now: Date = new Date()): Contact {
        this.assertEditable();
        return new Contact({ ...this.toProps(), email: validEmail(email), updatedAt: now });
    }

    archive(now: Date = new Date()): Contact {
        if (this.isArchived) throw new BusinessConflictError("contact is already archived");
        return new Contact({ ...this.toProps(), archivedAt: now, updatedAt: now });
    }

    reactivate(now: Date = new Date()): Contact {
        if (!this.isArchived) throw new BusinessConflictError("contact is not archived");
        return new Contact({ ...this.toProps(), archivedAt: null, updatedAt: now });
    }

    toProps(): ContactProps {
        return {
            id: this.id,
            ownerUserId: this.ownerUserId,
            name: this.name,
            email: this.email,
            archivedAt: this.archivedAt,
            createdAt: this.createdAt,
            updatedAt: this.updatedAt,
        };
    }

    private assertEditable(): void {
        if (this.isArchived) throw new BusinessConflictError("an archived contact cannot be edited");
    }
}
