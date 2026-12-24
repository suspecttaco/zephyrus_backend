import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import express from "express";
import type { Express } from "express";
import * as domainErrors from "../src/domain/errors.js";
import {
    DataIntegrityError,
    DomainValidationError,
    ForeignKeyViolationError,
    NotFoundError,
    PersistenceError,
    PersistenceUnavailableError,
    SerializationFailureError,
    UnauthenticatedError,
    UniqueConstraintViolationError,
} from "../src/domain/errors.js";
import { errorHandler, notFoundHandler } from "../src/presentation/error-handlers.js";
import { ERROR_MESSAGES, HttpError, asyncHandler, errorToResponse } from "../src/presentation/http.js";
import { methodNotAllowed } from "../src/presentation/method-not-allowed.js";
import type { ErrorCode } from "../src/presentation/http.js";
import { InMemoryAccountRepository } from "../src/infrastructure/memory/in-memory-account-repository.js";
import type { Account } from "../src/domain/entities/account.js";
import { readJson, startTestApp } from "./helpers.js";

const JSON_HEADERS = { "content-type": "application/json" };

function envelope(code: ErrorCode): { error: { code: ErrorCode; message: string } } {
    return { error: { code, message: ERROR_MESSAGES[code] } };
}

type DomainErrorCtor = new (message: string) => Error;

function domainCtor(name: string): DomainErrorCtor {
    return (domainErrors as unknown as Record<string, DomainErrorCtor>)[name];
}

function parserError(type: string, status: number): Error {
    return Object.assign(new Error("parser said something internal"), { type, status });
}

class ThrowingAccountRepository extends InMemoryAccountRepository {
    constructor(private readonly toThrow: Error) {
        super();
    }

    override findById(_id: string): Promise<Account | null> {
        return Promise.reject(this.toThrow);
    }
}

let v1Server: Server;
let v1Url: string;

function buildV1App(): Express {
    const app = express();
    app.use(express.json());
    const router = express.Router();
    router
        .route("/api/v1/things/:id")
        .get((req, res) => {
            res.status(200).json({ id: req.params.id });
        })
        .all(methodNotAllowed("GET"));
    router
        .route("/api/v1/items")
        .get((req, res) => {
            const limit = Number(req.query.limit);
            if (!Number.isInteger(limit) || limit < 1) {
                throw new HttpError(422, "unprocessable_entity");
            }
            res.status(200).json({ limit });
        })
        .post((req, res) => {
            const body = req.body as { email?: unknown };
            if (typeof body.email !== "string") {
                throw new HttpError(400, "invalid_request");
            }
            res.status(201).json({ email: body.email });
        })
        .all(methodNotAllowed("GET", "POST"));
    router.get("/api/v1/partial", (_req, res, next) => {
        res.status(200);
        res.write("partial");
        next(new Error("failure after headers sent"));
    });
    router.get(
        "/api/v1/async",
        asyncHandler(() => Promise.reject(new NotFoundError("missing async"))),
    );
    router.get("/api/v1/sync", () => {
        throw new UnauthenticatedError("token expired at 12:00 for ana@example.com");
    });
    app.use(router);
    app.use(notFoundHandler);
    app.use(errorHandler);
    return app;
}

before(async () => {
    v1Server = buildV1App().listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => v1Server.once("listening", resolve));
    const address = v1Server.address();
    if (typeof address !== "object" || address === null) throw new Error("no address");
    v1Url = `http://127.0.0.1:${String(address.port)}`;
});

after(async () => {
    await new Promise<void>((resolve) =>
        v1Server.close(() => {
            resolve();
        }),
    );
});

const DOMAIN_TABLE: [string, number, ErrorCode][] = [
    ["NotFoundError", 404, "not_found"],
    ["BusinessConflictError", 409, "conflict"],
    ["NegativeBalanceError", 409, "insufficient_funds"],
    ["CreditLimitExceededError", 409, "credit_limit_exceeded"],
    ["InvalidInstallmentPurchaseError", 409, "conflict"],
    ["EmailAlreadyRegisteredError", 409, "conflict"],
    ["DuplicateGroupMembershipError", 409, "conflict"],
    ["DomainValidationError", 400, "invalid_request"],
    ["InvalidMovementAmountError", 400, "invalid_request"],
    ["InvalidTransferError", 400, "invalid_request"],
    ["InvalidExpenseError", 422, "unprocessable_entity"],
    ["UnprocessableEntityError", 422, "unprocessable_entity"],
    ["InvalidLoanError", 400, "invalid_request"],
    ["LoanAlreadySettledError", 409, "conflict"],
    ["LoanPaymentExceedsBalanceError", 409, "conflict"],
    ["InvestmentNotActiveError", 409, "conflict"],
    ["InvalidBudgetPeriodError", 400, "invalid_request"],
    ["InvalidCredentialsError", 401, "unauthorized"],
    ["UnauthenticatedError", 401, "unauthorized"],
    ["ForbiddenError", 403, "forbidden"],
    ["UnauthorizedGroupActionError", 403, "forbidden"],
    ["UniqueConstraintViolationError", 409, "conflict"],
    ["ForeignKeyViolationError", 409, "conflict"],
    ["SerializationFailureError", 409, "conflict"],
    ["DataIntegrityError", 400, "invalid_request"],
    ["PersistenceUnavailableError", 503, "service_unavailable"],
    ["PersistenceError", 500, "internal_server_error"],
];

for (const [name, status, code] of DOMAIN_TABLE) {
    void test(`errorToResponse: ${name} -> ${String(status)} ${code} con mensaje fijo`, () => {
        const result = errorToResponse(new (domainCtor(name))("internal detail ana@example.com"));
        assert.equal(result.status, status);
        assert.deepEqual(result.body, envelope(code));
    });
}

void test("errorToResponse: ExpenseSplitMismatchError -> 422 con details split_mismatch y mensaje fijo", () => {
    const result = errorToResponse(new (domainCtor("ExpenseSplitMismatchError"))("internal detail ana@example.com"));
    assert.equal(result.status, 422);
    assert.deepEqual(result.body, {
        error: {
            ...envelope("unprocessable_entity").error,
            details: [
                {
                    field: "split",
                    reason: "split_mismatch",
                    message: "The shares do not add up to the required total.",
                },
            ],
        },
    });
});

void test("las subclases de persistencia extienden PersistenceError", () => {
    for (const ctor of [
        UniqueConstraintViolationError,
        PersistenceUnavailableError,
        ForeignKeyViolationError,
        DataIntegrityError,
        SerializationFailureError,
    ]) {
        assert.ok(new ctor("x") instanceof PersistenceError);
    }
});

void test("errorToResponse: errores del parser y HttpError", () => {
    assert.deepEqual(errorToResponse(parserError("entity.parse.failed", 400)), {
        status: 400,
        body: envelope("invalid_request"),
    });
    assert.deepEqual(errorToResponse(parserError("entity.too.large", 413)), {
        status: 413,
        body: envelope("payload_too_large"),
    });
    assert.deepEqual(errorToResponse(parserError("encoding.unsupported", 415)), {
        status: 415,
        body: envelope("unsupported_media_type"),
    });
    assert.deepEqual(errorToResponse(parserError("charset.unsupported", 415)), {
        status: 415,
        body: envelope("unsupported_media_type"),
    });
    assert.deepEqual(errorToResponse(parserError("request.aborted", 400)), {
        status: 400,
        body: envelope("invalid_request"),
    });
    assert.deepEqual(errorToResponse(Object.assign(new Error("x"), { status: 431 })), {
        status: 431,
        body: envelope("invalid_request"),
    });
    assert.deepEqual(errorToResponse(new HttpError(422, "unprocessable_entity")), {
        status: 422,
        body: envelope("unprocessable_entity"),
    });
    assert.equal(errorToResponse(new HttpError(418, "teapot")).status, 500);
});

void test("errorToResponse: valores no Error y errores desconocidos son 500 genérico", () => {
    for (const thrown of ["hunter2", null, undefined, 42, { message: "hunter2" }, new Error("hunter2")]) {
        const result = errorToResponse(thrown);
        assert.equal(result.status, 500);
        assert.deepEqual(result.body, envelope("internal_server_error"));
        assert.ok(!JSON.stringify(result).includes("hunter2"));
    }
});

void test("el catálogo de códigos es exactamente el especificado", () => {
    assert.deepEqual(Object.keys(ERROR_MESSAGES).sort(), [
        "conflict",
        "credit_limit_exceeded",
        "forbidden",
        "gateway_timeout",
        "insufficient_funds",
        "internal_server_error",
        "invalid_request",
        "member_not_addable",
        "method_not_allowed",
        "not_found",
        "payload_too_large",
        "service_unavailable",
        "too_many_requests",
        "unauthorized",
        "unprocessable_entity",
        "unsupported_media_type",
    ]);
    for (const message of Object.values(ERROR_MESSAGES)) {
        assert.ok(message.length > 0);
    }
});

void test("el message viene de la tabla fija, no de error.message", () => {
    const result = errorToResponse(new DomainValidationError("balance of ana@example.com is 10"));
    assert.equal(result.body.error.message, ERROR_MESSAGES.invalid_request);
    assert.ok(!JSON.stringify(result.body).includes("ana@example.com"));
});

void test("ruta inexistente en la app real -> 404 con envelope exacto", async () => {
    const ctx = await startTestApp();
    try {
        for (const [method, path] of [
            ["GET", "/api/nope"],
            ["POST", "/api/accounts/x/y/z"],
            ["DELETE", "/nada"],
        ] as const) {
            const response = await fetch(`${ctx.baseURL}${path}`, { method });
            assert.equal(response.status, 404);
            assert.match(response.headers.get("content-type") ?? "", /application\/json/);
            assert.deepEqual(await response.json(), envelope("not_found"));
        }
    } finally {
        await ctx.close();
    }
});

void test("JSON malformado -> 400, cuerpo excesivo -> 413, codificación no soportada -> 415", async () => {
    const ctx = await startTestApp();
    try {
        const malformed = await ctx.api(`/accounts`, {
            method: "POST",
            headers: JSON_HEADERS,
            body: "{invalid json",
        });
        assert.equal(malformed.status, 400);
        assert.deepEqual(await malformed.json(), envelope("invalid_request"));

        const huge = await ctx.api(`/accounts`, {
            method: "POST",
            headers: JSON_HEADERS,
            body: JSON.stringify({ name: "x".repeat(200 * 1024), type: "DEBIT" }),
        });
        assert.equal(huge.status, 413);
        assert.deepEqual(await huge.json(), envelope("payload_too_large"));

        const unsupported = await ctx.api(`/accounts`, {
            method: "POST",
            headers: { ...JSON_HEADERS, "content-encoding": "x-unknown" },
            body: JSON.stringify({ name: "x", type: "DEBIT" }),
        });
        assert.equal(unsupported.status, 415);
        assert.deepEqual(await unsupported.json(), envelope("unsupported_media_type"));
    } finally {
        await ctx.close();
    }
});

void test("regresión de cuentas: 404, 400 y éxito de cuentas conservan estado", async () => {
    const ctx = await startTestApp();
    try {
        const missing = await ctx.api(`/accounts/no-existe`);
        assert.equal(missing.status, 404);
        assert.deepEqual(await missing.json(), envelope("not_found"));

        const invalid = await ctx.api(`/accounts`, {
            method: "POST",
            headers: JSON_HEADERS,
            body: JSON.stringify({ name: "", type: "DEBIT" }),
        });
        assert.equal(invalid.status, 400);
        const problem = (await invalid.json()) as { error: { code: string; details: { field: string }[] } };
        assert.equal(problem.error.code, "invalid_request");
        assert.deepEqual(
            problem.error.details.map((detail) => detail.field),
            ["name"],
        );

        const created = await ctx.api(`/accounts`, {
            method: "POST",
            headers: JSON_HEADERS,
            body: JSON.stringify({ name: "Caja", type: "DEBIT" }),
        });
        assert.equal(created.status, 201);
        const account = await readJson(created);
        assert.equal(account.name, "Caja");
        assert.ok(!("error" in account));

        const list = await ctx.api(`/accounts`);
        assert.equal(list.status, 200);
        assert.ok(Array.isArray(await list.json()));
    } finally {
        await ctx.close();
    }
});

void test("repositorio que lanza Error('hunter2') -> 500 genérico sin filtraciones", async () => {
    const ctx = await startTestApp({ accountRepository: new ThrowingAccountRepository(new Error("hunter2")) });
    try {
        const response = await ctx.api(`/accounts/abc`);
        assert.equal(response.status, 500);
        assert.deepEqual(await response.json(), envelope("internal_server_error"));
        const headers = JSON.stringify([...response.headers.entries()]);
        assert.ok(!headers.includes("hunter2"));
    } finally {
        await ctx.close();
    }
});

void test("el cuerpo 5xx no contiene secreto, stack, clase ni ruta de fichero", async () => {
    class LeakyError extends Error {}
    const ctx = await startTestApp({ accountRepository: new ThrowingAccountRepository(new LeakyError("hunter2")) });
    try {
        const response = await ctx.api(`/accounts/abc`);
        const raw = await response.text();
        for (const forbidden of ["hunter2", "stack", "LeakyError", "errors.test", "node_modules", ".ts:", "/src/"]) {
            assert.ok(!raw.includes(forbidden), `la respuesta no debe contener ${forbidden}`);
        }
        assert.deepEqual(Object.keys(JSON.parse(raw) as object), ["error"]);
    } finally {
        await ctx.close();
    }
});

void test("PersistenceUnavailableError -> 503; UniqueConstraintViolationError -> 409", async () => {
    const unavailable = await startTestApp({
        accountRepository: new ThrowingAccountRepository(new PersistenceUnavailableError("pg://user:pw@host down")),
    });
    try {
        const response = await unavailable.api(`/accounts/abc`);
        assert.equal(response.status, 503);
        const raw = await response.text();
        assert.deepEqual(JSON.parse(raw), envelope("service_unavailable"));
        assert.ok(!raw.includes("pg://"));
    } finally {
        await unavailable.close();
    }

    const duplicate = await startTestApp({
        accountRepository: new ThrowingAccountRepository(new UniqueConstraintViolationError("accounts_pkey")),
    });
    try {
        const response = await duplicate.api(`/accounts/abc`);
        assert.equal(response.status, 409);
        const raw = await response.text();
        assert.deepEqual(JSON.parse(raw), envelope("conflict"));
        assert.ok(!raw.includes("accounts_pkey"));
    } finally {
        await duplicate.close();
    }
});

void test("errores síncronos y asíncronos llegan al mismo middleware; 401 sin pistas", async () => {
    const asyncResponse = await fetch(`${v1Url}/api/v1/async`);
    assert.equal(asyncResponse.status, 404);
    assert.deepEqual(await asyncResponse.json(), envelope("not_found"));

    const syncResponse = await fetch(`${v1Url}/api/v1/sync`);
    assert.equal(syncResponse.status, 401);
    const raw = await syncResponse.text();
    assert.deepEqual(JSON.parse(raw), envelope("unauthorized"));
    assert.ok(!raw.includes("expired"));
});

void test("con cabeceras ya enviadas no se escribe un segundo cuerpo", async () => {
    const response = await fetch(`${v1Url}/api/v1/partial`).then(
        async (res) => ({ status: res.status, text: await res.text().catch(() => "aborted") }),
        () => ({ status: 0, text: "aborted" }),
    );
    assert.ok(!response.text.includes("internal_server_error"));
    assert.ok(!response.text.includes("error"));
});

void test("query inválida -> 422; body inválido -> 400; ambos con envelope", async () => {
    for (const query of ["limit=abc", "limit=-1", ""]) {
        const response = await fetch(`${v1Url}/api/v1/items?${query}`);
        assert.equal(response.status, 422, query);
        assert.deepEqual(await response.json(), envelope("unprocessable_entity"), query);
    }

    const good = await fetch(`${v1Url}/api/v1/items?limit=5`);
    assert.equal(good.status, 200);

    const badBody = await fetch(`${v1Url}/api/v1/items`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ email: 7 }),
    });
    assert.equal(badBody.status, 400);
    assert.deepEqual(await badBody.json(), envelope("invalid_request"));
});

void test("las rutas de cuentas rechazan una consulta desconocida con 400, nunca 422", async () => {
    const ctx = await startTestApp();
    try {
        const response = await ctx.api(`/accounts?limit=abc`);
        assert.equal(response.status, 400);
    } finally {
        await ctx.close();
    }
});

void test("método no registrado en /api/v1 -> 405 con Allow; ruta inexistente -> 404", async () => {
    const put = await fetch(`${v1Url}/api/v1/items`, { method: "PUT", headers: JSON_HEADERS, body: "{}" });
    assert.equal(put.status, 405);
    assert.equal(put.headers.get("allow"), "GET, POST");
    assert.deepEqual(await put.json(), envelope("method_not_allowed"));

    const del = await fetch(`${v1Url}/api/v1/things/3f2b8c1e-5a4d-4e6f-9a1b-2c3d4e5f6a7b`, { method: "DELETE" });
    assert.equal(del.status, 405);
    assert.equal(del.headers.get("allow"), "GET");

    const missing = await fetch(`${v1Url}/api/v1/unknown`, { method: "PUT" });
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), envelope("not_found"));
});

void test("las rutas heredadas conservan el 404 ante método no registrado", async () => {
    const ctx = await startTestApp();
    try {
        const response = await fetch(`${ctx.baseURL}/api/health`, { method: "POST" });
        assert.equal(response.status, 404);
        assert.deepEqual(await response.json(), envelope("not_found"));
    } finally {
        await ctx.close();
    }
});

void test("/api/health y CSV conservan éxito intacto", async () => {
    const ctx = await startTestApp();
    try {
        const health = await fetch(`${ctx.baseURL}/api/health`);
        assert.equal(health.status, 200);
        assert.deepEqual(await health.json(), { status: "ok" });
        const csv = await fetch(`${ctx.baseURL}/api/movements/export`);
        assert.equal(csv.status, 200);
        assert.match(csv.headers.get("content-type") ?? "", /text\/csv/);
        await csv.text();
    } finally {
        await ctx.close();
    }
});
