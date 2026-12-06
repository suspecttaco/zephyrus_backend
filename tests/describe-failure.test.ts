import { test } from "node:test";
import assert from "node:assert/strict";
import {
    ComputeTaskError,
    ComputeTimeoutError,
    ComputeUnavailableError,
    PersistenceError,
    PersistenceUnavailableError,
    UniqueConstraintViolationError,
} from "../src/domain/errors.js";
import { describeFailure } from "../src/infrastructure/describe-failure.js";
import { ConfigError } from "../src/infrastructure/persistence-config.js";
import { MigrationLockTimeoutError, SchemaNotReadyError } from "../src/infrastructure/postgres/migrator.js";
import { SeedNotAllowedError } from "../src/infrastructure/seed/development-seed.js";

const SECRET = "SECRETSENTINEL";
const SQL = `INSERT INTO users VALUES ('${SECRET}')`;

function persistenceError(sqlState: string | null): PersistenceError {
    return new PersistenceError("persistence operation failed", { cause: { sqlState, constraint: null, table: null } });
}

const cases: [string, unknown, string][] = [
    ["ConfigError", new ConfigError("DATABASE_URL", "is not a valid URL"), "DATABASE_URL is not a valid URL"],
    [
        "SchemaNotReadyError",
        new SchemaNotReadyError(),
        "database schema is not up to date; run the migrate command (npm run db:migrate)",
    ],
    ["MigrationLockTimeoutError", new MigrationLockTimeoutError(), "another migration process is holding the lock"],
    ["SeedNotAllowedError", new SeedNotAllowedError(), "seed and rollback are not allowed when NODE_ENV=production"],
    ["PersistenceUnavailableError", new PersistenceUnavailableError("database unavailable"), "database unreachable"],
    ["PersistenceError 3D000", persistenceError("3D000"), "database does not exist; create it first"],
    ["PersistenceError 28P01", persistenceError("28P01"), "database authentication failed"],
    ["PersistenceError 28000", persistenceError("28000"), "database authentication failed"],
    ["PersistenceError 42P07", persistenceError("42P07"), "database error (SQLSTATE 42P07)"],
    [
        "UniqueConstraintViolationError 23505",
        new UniqueConstraintViolationError("unique constraint violated", {
            cause: { sqlState: "23505", constraint: null, table: null },
        }),
        "database error (SQLSTATE 23505)",
    ],
    ["PersistenceError sin SQLSTATE", persistenceError(null), "PersistenceError"],
    ["ComputeTaskError", new ComputeTaskError({ cause: new Error(SQL) }), "compute task-failed"],
    ["ComputeTimeoutError", new ComputeTimeoutError(), "compute timeout"],
    ["ComputeUnavailableError saturated", new ComputeUnavailableError("saturated"), "compute saturated"],
    ["ComputeUnavailableError crashed", new ComputeUnavailableError("crashed"), "compute crashed"],
    ["TypeError", new TypeError("boom"), "TypeError"],
    ["valor que no es Error", "texto", "unknown error"],
    ["null", null, "unknown error"],
];

for (const [label, error, expected] of cases) {
    void test(`describeFailure(${label}) devuelve «${expected}»`, () => {
        assert.equal(describeFailure(error), expected);
    });
}

void test("describeFailure nunca incluye mensajes crudos con contraseñas, URL ni SQL", () => {
    const hostile = [
        new Error(`connect failed postgres://u:${SECRET}@h/db`),
        new PersistenceError(SQL, { cause: { sqlState: null, constraint: SECRET, table: SQL } }),
        persistenceError("42P07"),
        Object.assign(new Error(SQL), { query: SQL, parameters: [SECRET] }),
    ];
    for (const error of hostile) {
        const description = describeFailure(error);
        assert.ok(!description.includes(SECRET), description);
        assert.ok(!description.includes("INSERT"), description);
        assert.ok(!description.includes("postgres://"), description);
    }
});
