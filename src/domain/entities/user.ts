import { Email, RESERVED_EMAIL_DOMAIN } from "../value-objects/email.js";
import { UserRole } from "../enums.js";
import { DomainValidationError } from "../errors.js";

export const DELETED_USER_NAME = "Usuario eliminado";

export interface UserProps {
    id: string;
    email: Email;
    passwordHash: string;
    name: string;
    role: UserRole;
    createdAt: Date;
    emailVerifiedAt: Date | null;
    credentialsChangedAt: Date | null;
    deletedAt: Date | null;
}

function ownEmail(raw: string): Email {
    const email = Email.create(raw);
    if (email.isReserved()) throw new DomainValidationError("email domain is reserved");
    return email;
}

export class User {
    readonly id: string;
    readonly email: Email;
    readonly passwordHash: string;
    readonly name: string;
    readonly role: UserRole;
    readonly createdAt: Date;
    readonly emailVerifiedAt: Date | null;
    readonly credentialsChangedAt: Date | null;
    readonly deletedAt: Date | null;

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
    }

    static create(props: { id: string; email: string; passwordHash: string; name: string; role?: UserRole }): User {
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
        });
    }

    static restore(props: {
        id: string;
        email: Email;
        passwordHash: string;
        name: string;
        createdAt: Date;
        role?: UserRole;
        emailVerifiedAt?: Date | null;
        credentialsChangedAt?: Date | null;
        deletedAt?: Date | null;
    }): User {
        return new User({
            ...props,
            role: props.role ?? UserRole.MEMBER,
            emailVerifiedAt: props.emailVerifiedAt ?? null,
            credentialsChangedAt: props.credentialsChangedAt ?? null,
            deletedAt: props.deletedAt ?? null,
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
        });
    }

    withPasswordHash(passwordHash: string): User {
        return this.copy({ passwordHash });
    }

    withNewPassword(passwordHash: string, at: Date): User {
        return this.copy({ passwordHash, credentialsChangedAt: at });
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
            ...changes,
        });
    }
}
