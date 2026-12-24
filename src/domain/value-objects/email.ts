import { DomainValidationError } from "../errors.js";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Dominio de las cuentas eliminadas: nadie puede tomarlo como correo propio.
export const RESERVED_EMAIL_DOMAIN = "deleted.invalid";

export class Email {
    private readonly value: string;

    private constructor(value: string) {
        this.value = value;
    }

    static create(raw: string): Email {
        const normalized = raw.trim().toLowerCase();
        if (!EMAIL_REGEX.test(normalized)) {
            throw new DomainValidationError(`invalid email format: ${raw}`);
        }

        return new Email(normalized);
    }

    isReserved(): boolean {
        return this.value.endsWith(`@${RESERVED_EMAIL_DOMAIN}`);
    }

    toString(): string {
        return this.value;
    }

    equals(other: Email): boolean {
        return this.value === other.value;
    }
}
