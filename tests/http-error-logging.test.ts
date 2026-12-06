import { test } from "node:test";
import assert from "node:assert/strict";
import { ComputeTaskError, ComputeTimeoutError, ComputeUnavailableError } from "../src/domain/errors.js";
import type { Account } from "../src/domain/entities/account.js";
import { InMemoryAccountRepository } from "../src/infrastructure/memory/in-memory-account-repository.js";
import { captureConsole } from "./support/auth-support.js";
import { readJson, startTestApp } from "./helpers.js";

const CONNECTION = "postgres://app:clave-de-base-777@db.interna:5432/finanzas";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c3VhcmlvIn0.firma-secreta-888";

class ThrowingAccountRepository extends InMemoryAccountRepository {
    constructor(private readonly failure: Error) {
        super();
    }

    override findById(_id: string): Promise<Account | null> {
        return Promise.reject(this.failure);
    }
}

interface Outcome {
    status: number;
    body: Record<string, unknown>;
    output: string;
    errors: Record<string, unknown>[];
    requests: Record<string, unknown>[];
}

async function provoke(failure: Error): Promise<Outcome> {
    const app = await startTestApp({ accountRepository: new ThrowingAccountRepository(failure) });
    const capture = captureConsole();
    try {
        const response = await app.api("/accounts/cualquiera");
        const body = await readJson(response);
        await new Promise((resolve) => setTimeout(resolve, 30));
        const output = capture.output();
        const parsed = output
            .split("\n")
            .filter((line) => line.startsWith("{"))
            .map((line) => JSON.parse(line) as Record<string, unknown>);
        return {
            status: response.status,
            body,
            output,
            errors: parsed.filter((entry) => entry.event === "http_error"),
            requests: parsed.filter((entry) => entry.event === "http_request"),
        };
    } finally {
        capture.restore();
        await app.close();
    }
}

void test("un error genérico deja una sola línea http_error con clase, código y mensaje, sin pila ni cause", async () => {
    const failure = new TypeError(`fallo de conexion ${CONNECTION} con ${JWT}`, {
        cause: new Error("causa-interna-999 usuario@example.test"),
    });
    failure.stack = `TypeError: x\n    at secreto (/srv/app/clave-pila-555.ts:1:1)`;
    const outcome = await provoke(failure);
    assert.equal(outcome.status, 500);
    assert.deepEqual(outcome.body, {
        error: { code: "internal_server_error", message: "An unexpected error occurred." },
    });
    assert.equal(outcome.errors.length, 1);
    const [entry] = outcome.errors;
    assert.deepEqual(Object.keys(entry), [
        "at",
        "level",
        "event",
        "status",
        "errorName",
        "code",
        "message",
        "requestId",
    ]);
    assert.equal(entry.level, "error");
    assert.equal(entry.status, 500);
    assert.equal(entry.errorName, "TypeError");
    assert.equal(entry.code, "internal_server_error");
    assert.match(String(entry.message), /fallo de conexion/);
    for (const leaked of [
        "clave-de-base-777",
        "firma-secreta-888",
        "causa-interna-999",
        "clave-pila-555",
        "usuario@example",
    ]) {
        assert.ok(!outcome.output.includes(leaked), leaked);
    }
    assert.doesNotMatch(outcome.output, /\[api\]|\n\s+at /);
});

void test("el mensaje de http_error se trunca a 200 caracteres", async () => {
    const outcome = await provoke(new Error("m".repeat(3000)));
    const message = String(outcome.errors[0].message);
    assert.equal(message.length, 203);
    assert.ok(message.startsWith("mmmm"));
});

void test("ComputeError registra solo clase y razón, nunca la causa", async () => {
    const cause = new Error("causa-del-hilo-123 datos-del-hogar");
    const cases: [Error, number, string, string][] = [
        [
            new ComputeUnavailableError("saturated", { cause }),
            503,
            "service_unavailable",
            "ComputeUnavailableError saturated",
        ],
        [
            new ComputeUnavailableError("closed", { cause }),
            503,
            "service_unavailable",
            "ComputeUnavailableError closed",
        ],
        [new ComputeTimeoutError({ cause }), 504, "gateway_timeout", "ComputeTimeoutError"],
        [new ComputeTaskError({ cause }), 500, "internal_server_error", "ComputeTaskError"],
    ];
    for (const [failure, status, code, message] of cases) {
        const outcome = await provoke(failure);
        assert.equal(outcome.status, status, message);
        assert.equal(outcome.errors.length, 1, message);
        assert.equal(outcome.errors[0].code, code, message);
        assert.equal(outcome.errors[0].message, message);
        assert.equal(outcome.errors[0].errorName, failure.constructor.name);
        assert.ok(!outcome.output.includes("causa-del-hilo-123"), message);
    }
});

void test("la línea http_request de un 500 comparte requestId con http_error y lleva errorCode", async () => {
    const outcome = await provoke(new Error("falla"));
    assert.equal(outcome.requests.length, 1);
    assert.equal(outcome.requests[0].level, "error");
    assert.equal(outcome.requests[0].errorCode, "internal_server_error");
    assert.equal(outcome.requests[0].requestId, outcome.errors[0].requestId);
    assert.match(String(outcome.errors[0].requestId), /^[0-9a-f-]{36}$/);
});

void test("los errores de dominio 4xx no emiten http_error", async () => {
    const app = await startTestApp();
    const capture = captureConsole();
    try {
        await (await app.api("/accounts/00000000-0000-4000-8000-000000000000")).arrayBuffer();
        await (await app.api("/nada")).arrayBuffer();
        await new Promise((resolve) => setTimeout(resolve, 30));
    } finally {
        capture.restore();
        await app.close();
    }
    assert.doesNotMatch(capture.output(), /http_error/);
});
