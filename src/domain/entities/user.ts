import { Email } from "../value-objects/email.js";
import { UserRole } from "../enums.js";
import { DomainValidationError } from "../errors.js";

export interface UserProps {
    id: string;
    email: Email;
    passwordHash: string;
    name: string;
    role: UserRole;
    createdAt: Date;
    emailVerifiedAt: Date | null;
    credentialsChangedAt: Date | null;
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

    private constructor(props: UserProps) {
        this.id = props.id;
        this.email = props.email;
        this.passwordHash = props.passwordHash;
        this.name = props.name;
        this.role = props.role;
        this.createdAt = props.createdAt;
        this.emailVerifiedAt = props.emailVerifiedAt;
        this.credentialsChangedAt = props.credentialsChangedAt;
    }

    static create(props: { id: string; email: string; passwordHash: string; name: string; role?: UserRole }): User {
        if (!props.name.trim()) {
            throw new DomainValidationError("name is required");
        }

        return new User({
            id: props.id,
            email: Email.create(props.email),
            passwordHash: props.passwordHash,
            name: props.name.trim(),
            role: props.role ?? UserRole.MEMBER,
            createdAt: new Date(),
            emailVerifiedAt: null,
            credentialsChangedAt: null,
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
    }): User {
        return new User({
            ...props,
            role: props.role ?? UserRole.MEMBER,
            emailVerifiedAt: props.emailVerifiedAt ?? null,
            credentialsChangedAt: props.credentialsChangedAt ?? null,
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
        const email = changes.email === undefined ? this.email : Email.create(changes.email);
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
            ...changes,
        });
    }
}
