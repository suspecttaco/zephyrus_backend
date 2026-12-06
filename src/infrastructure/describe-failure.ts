import {
    ComputeTaskError,
    ComputeTimeoutError,
    ComputeUnavailableError,
    PersistenceError,
    PersistenceUnavailableError,
} from "../domain/errors.js";
import { ConfigError } from "./persistence-config.js";
import { MigrationLockTimeoutError, SchemaNotReadyError } from "./postgres/migrator.js";
import { SeedNotAllowedError } from "./seed/development-seed.js";

const AUTHENTICATION_SQLSTATES = new Set(["28P01", "28000"]);

function sqlStateOf(error: PersistenceError): string | null {
    const cause: unknown = error.cause;
    if (typeof cause !== "object" || cause === null || !("sqlState" in cause)) return null;
    return typeof cause.sqlState === "string" ? cause.sqlState : null;
}

// Nunca el mensaje crudo del error: el del driver puede incluir la URL de conexión.
export function describeFailure(error: unknown): string {
    if (
        error instanceof ConfigError ||
        error instanceof SchemaNotReadyError ||
        error instanceof MigrationLockTimeoutError ||
        error instanceof SeedNotAllowedError
    ) {
        return error.message;
    }
    if (error instanceof ComputeUnavailableError) return `compute ${error.reason}`;
    if (error instanceof ComputeTimeoutError) return "compute timeout";
    if (error instanceof ComputeTaskError) return "compute task-failed";
    if (error instanceof PersistenceUnavailableError) return "database unreachable";
    if (error instanceof PersistenceError) {
        const sqlState = sqlStateOf(error);
        if (sqlState === "3D000") return "database does not exist; create it first";
        if (sqlState !== null && AUTHENTICATION_SQLSTATES.has(sqlState)) return "database authentication failed";
        if (sqlState !== null) return `database error (SQLSTATE ${sqlState})`;
    }
    return error instanceof Error ? error.constructor.name : "unknown error";
}
