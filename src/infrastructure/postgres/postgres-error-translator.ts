import { QueryFailedError, TypeORMError } from "typeorm";
import {
    DataIntegrityError,
    DomainError,
    ForeignKeyViolationError,
    PersistenceError,
    PersistenceUnavailableError,
    SerializationFailureError,
    UnauthenticatedError,
    UniqueConstraintViolationError,
} from "../../domain/errors.js";

const NETWORK_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "ENOTFOUND", "EAI_AGAIN"]);
const UNAVAILABLE_SQLSTATES = new Set(["57P01", "57P02", "57P03"]);
const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;
// pg lanza estos dos errores sin SQLSTATE; es lo único que permite reconocer una conexión caída.
const UNAVAILABLE_MESSAGES = new Set(["Connection terminated unexpectedly", "timeout exceeded when trying to connect"]);

interface DriverFacts {
    code: string | null;
    constraint: string | null;
    table: string | null;
    message: string | null;
}

function text(source: Record<string, unknown>, key: string): string | null {
    const value = source[key];
    return typeof value === "string" ? value : null;
}

function readFacts(error: unknown): DriverFacts {
    const source: unknown = error instanceof QueryFailedError ? (error.driverError as unknown) : error;
    if (typeof source !== "object" || source === null) {
        return { code: null, constraint: null, table: null, message: null };
    }
    const record = source as Record<string, unknown>;
    return {
        code: text(record, "code"),
        constraint: text(record, "constraint"),
        table: text(record, "table"),
        message: text(record, "message"),
    };
}

type PersistenceErrorClass = new (message: string, options?: ErrorOptions) => PersistenceError;

function classify(facts: DriverFacts): { type: PersistenceErrorClass; message: string } | null {
    const { code, message } = facts;
    if (code !== null) {
        if (code === "23505") return { type: UniqueConstraintViolationError, message: "unique constraint violated" };
        if (code === "23503") return { type: ForeignKeyViolationError, message: "foreign key constraint violated" };
        if (code === "23502" || code === "23514" || code.startsWith("22")) {
            return { type: DataIntegrityError, message: "data integrity constraint violated" };
        }
        if (code === "40001" || code === "40P01") {
            return { type: SerializationFailureError, message: "transaction conflict" };
        }
        if (
            code.startsWith("08") ||
            code.startsWith("53") ||
            UNAVAILABLE_SQLSTATES.has(code) ||
            NETWORK_CODES.has(code)
        ) {
            return { type: PersistenceUnavailableError, message: "database unavailable" };
        }
    }
    if (message !== null && UNAVAILABLE_MESSAGES.has(message)) {
        return { type: PersistenceUnavailableError, message: "database unavailable" };
    }
    if (code !== null && SQLSTATE_PATTERN.test(code)) {
        return { type: PersistenceError, message: "persistence operation failed" };
    }
    return null;
}

export function translatePersistenceError(error: unknown): unknown {
    if (error instanceof DomainError) return error;

    const facts = readFacts(error);
    // Lo lanza el disparador que rechaza crear datos de una cuenta eliminada: la sesión ya no existe.
    if (facts.code === "ZP401") return new UnauthenticatedError("unauthenticated");
    const classified = classify(facts);
    const resolved =
        classified ??
        (error instanceof TypeORMError ? { type: PersistenceError, message: "persistence operation failed" } : null);
    if (resolved === null) return error;

    // Solo estos tres campos: query, parameters y detail del driver contienen valores de columna.
    return new resolved.type(resolved.message, {
        cause: { sqlState: facts.code, constraint: facts.constraint, table: facts.table },
    });
}
