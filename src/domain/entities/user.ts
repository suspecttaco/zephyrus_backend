import { Email, RESERVED_EMAIL_DOMAIN } from "../value-objects/email.js";
import { UserRole } from "../enums.js";
import { DomainValidationError } from "../errors.js";

export const DELETED_USER_NAME = "Usuario eliminado";

export interface GoogleLink {
    subject: string;
    email: string;
    linkedAt: Date;
}

export interface UserProps {
    id: string;
    email: Email;
    // null en las cuentas creadas con Google que aún no tienen contraseña.
    passwordHash: string | null;
    name: string;
    role: UserRole;
    createdAt: Date;
    emailVerifiedAt: Date | null;
    credentialsChangedAt: Date | null;
    deletedAt: Date | null;
    google: GoogleLink | null;
}

function ownEmail(raw: string): Email {
    const email = Email.create(raw);
    if (email.isReserved()) throw new DomainValidationError("email domain is reserved");
    return email;
}

export class User {
    readonly id: string;
    readonly email: Email;
    readonly passwordHash: string | null;
    readonly name: string;
    readonly role: UserRole;
    readonly createdAt: Date;
    readonly emailVerifiedAt: Date | null;
    readonly credentialsChangedAt: Date | null;
    readonly deletedAt: Date | null;
    readonly google: GoogleLink | null;

    private constructor(props: UserProps) {
        this.id = props.id;
        this.email = props.email;
        this.passwordHash = props.passwordHash;
        this.name = props.name;
        this.role = props.role;
        this.createdAt = props.createdAt;
        this.emailVerifiedAt = props.emailVerifiedAt;
        this.credentialsChangedAt = props.credentialsChangedAt;
        this.deletedAt = props.deletedAt;
        this.google = props.google;
    }

    static create(props: {
        id: string;
        email: string;
        passwordHash: string | null;
        name: string;
        role?: UserRole;
    }): User {
        if (!props.name.trim()) {
            throw new DomainValidationError("name is required");
        }

        return new User({
            id: props.id,
            email: ownEmail(props.email),
            passwordHash: props.passwordHash,
            name: props.name.trim(),
            role: props.role ?? UserRole.MEMBER,
            createdAt: new Date(),
            emailVerifiedAt: null,
            credentialsChangedAt: null,
            deletedAt: null,
            google: null,
        });
    }

    static restore(props: {
        id: string;
        email: Email;
        passwordHash: string | null;
        name: string;
        createdAt: Date;
        role?: UserRole;
        emailVerifiedAt?: Date | null;
        credentialsChangedAt?: Date | null;
        deletedAt?: Date | null;
        google?: GoogleLink | null;
    }): User {
        return new User({
            ...props,
            role: props.role ?? UserRole.MEMBER,
            emailVerifiedAt: props.emailVerifiedAt ?? null,
            credentialsChangedAt: props.credentialsChangedAt ?? null,
            deletedAt: props.deletedAt ?? null,
            google: props.google ?? null,
        });
    }

    isDeleted(): boolean {
        return this.deletedAt !== null;
    }

    // La fila se conserva porque los gastos y saldos ajenos la referencian; el correo deja libre el original.
    anonymize(at: Date, unusableHash: string, alias: string = this.id): User {
        return this.copy({
            name: DELETED_USER_NAME,
            email: Email.create(`deleted+${alias}@${RESERVED_EMAIL_DOMAIN}`),
            passwordHash: unusableHash,
            role: UserRole.MEMBER,
            emailVerifiedAt: null,
            credentialsChangedAt: at,
            deletedAt: at,
            google: null,
        });
    }

    withPasswordHash(passwordHash: string): User {
        return this.copy({ passwordHash });
    }

    withNewPassword(passwordHash: string, at: Date): User {
        return this.copy({ passwordHash, credentialsChangedAt: at });
    }

    hasPassword(): boolean {
        return this.passwordHash !== null;
    }

    linkGoogle(link: GoogleLink): User {
        return this.copy({ google: { ...link, email: link.email.trim().toLowerCase() } });
    }

    unlinkGoogle(): User {
        return this.copy({ google: null });
    }

    verifyEmail(at: Date): User {
        return this.emailVerifiedAt ? this : this.copy({ emailVerifiedAt: at });
    }

    withProfile(changes: { name?: string; email?: string }): User {
        const name = changes.name === undefined ? this.name : changes.name.trim();
        if (!name) throw new DomainValidationError("name is required");
        const email = changes.email === undefined ? this.email : ownEmail(changes.email);
        return this.copy({ name, email, emailVerifiedAt: email.equals(this.email) ? this.emailVerifiedAt : null });
    }

    // La contraseña se anula y Google se conserva solo si es la misma dirección: quien tenga las credenciales
    // anteriores queda fuera.
    withSupportEmail(address: string, at: Date): User {
        const email = ownEmail(address);
        return this.copy({
            email,
            emailVerifiedAt: at,
            passwordHash: null,
            credentialsChangedAt: at,
            google: this.google?.email === email.toString() ? this.google : null,
        });
    }

    withRole(role: UserRole): User {
        return this.copy({ role });
    }

    toJSON(): { id: string; email: string; name: string; role: UserRole; createdAt: Date; emailVerified: boolean } {
        return {
            id: this.id,
            email: this.email.toString(),
            name: this.name,
            role: this.role,
            createdAt: this.createdAt,
            emailVerified: this.emailVerifiedAt !== null,
        };
    }

    private copy(changes: Partial<UserProps>): User {
        return new User({
            id: this.id,
            email: this.email,
            passwordHash: this.passwordHash,
            name: this.name,
            role: this.role,
            createdAt: this.createdAt,
            emailVerifiedAt: this.emailVerifiedAt,
            credentialsChangedAt: this.credentialsChangedAt,
            deletedAt: this.deletedAt,
            google: this.google,
            ...changes,
        });
    }
}
