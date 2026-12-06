import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { QueryFailedError, TypeORMError } from "typeorm";
import {
    DataIntegrityError,
    ForeignKeyViolationError,
    NotFoundError,
    PersistenceError,
    PersistenceUnavailableError,
    SerializationFailureError,
    UniqueConstraintViolationError,
} from "../src/domain/errors.js";
import type { DomainError } from "../src/domain/errors.js";
import { translatePersistenceError } from "../src/infrastructure/postgres/postgres-error-translator.js";
import { errorToResponse } from "../src/presentation/http.js";

const SQL = "INSERT INTO users (password_hash) VALUES ($1)";
const PARAMETER = "PARAMSENTINEL";
const DETAIL = "Key (email)=(DETAILSENTINEL@example.test) already exists.";

function driverError(fields: Record<string, string>): Error {
    return Object.assign(new Error("driver message DETAILSENTINEL"), { detail: DETAIL, ...fields });
}

function queryFailed(fields: Record<string, string>): QueryFailedError {
    return new QueryFailedError(SQL, [PARAMETER], driverError(fields));
}

type ErrorClass = new (...args: never[]) => Error;

const cases: [string, () => unknown, ErrorClass][] = [
    [
        "23505",
        () => queryFailed({ code: "23505", constraint: "uq_users_email", table: "users" }),
        UniqueConstraintViolationError,
    ],
    ["23503", () => queryFailed({ code: "23503", constraint: "fk_accounts_user" }), ForeignKeyViolationError],
    ["23502", () => queryFailed({ code: "23502" }), DataIntegrityError],
    ["23514", () => queryFailed({ code: "23514", constraint: "ck_accounts_balance" }), DataIntegrityError],
    ["22P02", () => queryFailed({ code: "22P02" }), DataIntegrityError],
    ["22001", () => queryFailed({ code: "22001" }), DataIntegrityError],
    ["22021", () => queryFailed({ code: "22021" }), DataIntegrityError],
    ["40001", () => queryFailed({ code: "40001" }), SerializationFailureError],
    ["40P01", () => queryFailed({ code: "40P01" }), SerializationFailureError],
    ["08006", () => queryFailed({ code: "08006" }), PersistenceUnavailableError],
    ["53300", () => queryFailed({ code: "53300" }), PersistenceUnavailableError],
    ["57P01", () => queryFailed({ code: "57P01" }), PersistenceUnavailableError],
    ["57P02", () => queryFailed({ code: "57P02" }), PersistenceUnavailableError],
    ["57P03", () => queryFailed({ code: "57P03" }), PersistenceUnavailableError],
    ["ECONNREFUSED", () => driverError({ code: "ECONNREFUSED" }), PersistenceUnavailableError],
    ["ECONNRESET", () => driverError({ code: "ECONNRESET" }), PersistenceUnavailableError],
    ["ETIMEDOUT", () => driverError({ code: "ETIMEDOUT" }), PersistenceUnavailableError],
    ["EPIPE", () => driverError({ code: "EPIPE" }), PersistenceUnavailableError],
    ["ENOTFOUND", () => driverError({ code: "ENOTFOUND" }), PersistenceUnavailableError],
    ["EAI_AGAIN", () => driverError({ code: "EAI_AGAIN" }), PersistenceUnavailableError],
    [
        "mensaje Connection terminated",
        () => new Error("Connection terminated unexpectedly"),
        PersistenceUnavailableError,
    ],
    [
        "mensaje timeout de conexión",
        () => new Error("timeout exceeded when trying to connect"),
        PersistenceUnavailableError,
    ],
    ["SQLSTATE desconocido XX000", () => queryFailed({ code: "XX000" }), PersistenceError],
    ["TypeORMError genérico", () => new TypeORMError("boom"), PersistenceError],
];

for (const [label, make, expectedClass] of cases) {
    void test(`${label} se traduce a ${expectedClass.name}`, () => {
        const result = translatePersistenceError(make());
        assert.equal(result instanceof expectedClass, true, String(result));
        assert.equal((result as Error).constructor, expectedClass);
    });
}

void test("un DomainError entrante se devuelve idéntico", () => {
    const original = new NotFoundError("x");
    assert.equal(translatePersistenceError(original), original);
    const unique = new UniqueConstraintViolationError("x");
    assert.equal(translatePersistenceError(unique), unique);
});

void test("errores de programación y valores no-Error no se reclasifican", () => {
    const programming = new TypeError("undefined is not a function");
    assert.equal(translatePersistenceError(programming), programming);
    assert.equal(translatePersistenceError("text"), "text");
    assert.equal(translatePersistenceError(null), null);
});

void test("mensaje fijo por clase, sin texto del driver", () => {
    const messages = new Set<string>();
    for (const [, make] of cases) {
        const result = translatePersistenceError(make()) as Error;
        assert.ok(!result.message.includes("DETAILSENTINEL"));
        assert.ok(!result.message.includes(PARAMETER));
        messages.add(`${result.constructor.name}:${result.message}`);
    }
    assert.equal(messages.size, 6);
});

void test("la cause es exactamente { sqlState, constraint, table } y no filtra consulta, parámetros ni detail", () => {
    const result = translatePersistenceError(
        queryFailed({ code: "23505", constraint: "uq_users_email", table: "users" }),
    ) as DomainError;
    assert.deepEqual(result.cause, { sqlState: "23505", constraint: "uq_users_email", table: "users" });
    const printed = inspect(result, { depth: 10 });
    assert.ok(!printed.includes(SQL));
    assert.ok(!printed.includes(PARAMETER));
    assert.ok(!printed.includes("DETAILSENTINEL"));
});

void test("errorToResponse produce 409, 409, 400, 409, 503 y 500", () => {
    const statusOf = (make: () => unknown): number => errorToResponse(translatePersistenceError(make())).status;
    assert.equal(
        statusOf(() => queryFailed({ code: "23505" })),
        409,
    );
    assert.equal(
        statusOf(() => queryFailed({ code: "23503" })),
        409,
    );
    assert.equal(
        statusOf(() => queryFailed({ code: "23514" })),
        400,
    );
    assert.equal(
        statusOf(() => queryFailed({ code: "40001" })),
        409,
    );
    assert.equal(
        statusOf(() => driverError({ code: "ECONNREFUSED" })),
        503,
    );
    assert.equal(
        statusOf(() => queryFailed({ code: "XX000" })),
        500,
    );
});
