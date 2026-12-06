import { Email } from "../value-objects/email.js";
import { UserRole } from "../enums.js";
import { DomainValidationError } from "../errors.js";

export class User {
    readonly id: string;
    readonly email: Email;
    readonly passwordHash: string;
    readonly name: string;
    readonly role: UserRole;
    readonly createdAt: Date;

    private constructor(props: {
        id: string;
        email: Email;
        passwordHash: string;
        name: string;
        role: UserRole;
        createdAt: Date;
    }) {
        this.id = props.id;
        this.email = props.email;
        this.passwordHash = props.passwordHash;
        this.name = props.name;
        this.role = props.role;
        this.createdAt = props.createdAt;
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
        });
    }

    static restore(props: {
        id: string;
        email: Email;
        passwordHash: string;
        name: string;
        createdAt: Date;
        role?: UserRole;
    }): User {
        return new User({ ...props, role: props.role ?? UserRole.MEMBER });
    }

    withPasswordHash(passwordHash: string): User {
        return new User({
            id: this.id,
            email: this.email,
            passwordHash,
            name: this.name,
            role: this.role,
            createdAt: this.createdAt,
        });
    }

    withProfile(changes: { name?: string; email?: string }): User {
        const name = changes.name === undefined ? this.name : changes.name.trim();
        if (!name) throw new DomainValidationError("name is required");
        return new User({
            id: this.id,
            email: changes.email === undefined ? this.email : Email.create(changes.email),
            passwordHash: this.passwordHash,
            name,
            role: this.role,
            createdAt: this.createdAt,
        });
    }

    withRole(role: UserRole): User {
        return new User({
            id: this.id,
            email: this.email,
            passwordHash: this.passwordHash,
            name: this.name,
            role,
            createdAt: this.createdAt,
        });
    }

    toJSON(): { id: string; email: string; name: string; role: UserRole; createdAt: Date } {
        return {
            id: this.id,
            email: this.email.toString(),
            name: this.name,
            role: this.role,
            createdAt: this.createdAt,
        };
    }
}
