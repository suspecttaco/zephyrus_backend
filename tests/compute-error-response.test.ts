import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { ComputeTaskError, ComputeTimeoutError, ComputeUnavailableError } from "../src/domain/errors.js";
import { ERROR_MESSAGES, errorToResponse } from "../src/presentation/http.js";
import { errorHandler } from "../src/presentation/error-handlers.js";
import { buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";

const SECRET = "SECRETSENTINEL at /srv/app/secret.ts:1:1";

function withCause<T extends Error>(make: (options: ErrorOptions) => T): T {
    return make({ cause: new Error(SECRET) });
}

void test("R12: saturated, closed y crashed responden 503 service_unavailable, con Retry-After solo en saturacion", () => {
    for (const reason of ["saturated", "closed", "crashed"] as const) {
        const response = errorToResponse(withCause((options) => new ComputeUnavailableError(reason, options)));
        assert.equal(response.status, 503, reason);
        assert.deepEqual(response.body, {
            error: { code: "service_unavailable", message: ERROR_MESSAGES.service_unavailable },
        });
        assert.deepEqual(response.headers, reason === "saturated" ? { "Retry-After": "1" } : undefined, reason);
    }
});

void test("R12: el tiempo limite responde 504 gateway_timeout con mensaje fijo", () => {
    const response = errorToResponse(withCause((options) => new ComputeTimeoutError(options)));
    assert.equal(response.status, 504);
    assert.deepEqual(response.body, {
        error: { code: "gateway_timeout", message: "The operation took too long to complete." },
    });
    assert.equal(response.headers, undefined);
});

void test("R12: una tarea que lanza y una tarea desconocida responden 500 internal_server_error", () => {
    for (const error of [
        withCause((options) => new ComputeTaskError(options)),
        withCause((options) => new ComputeUnavailableError("unknown-task", options)),
    ]) {
        const response = errorToResponse(error);
        assert.equal(response.status, 500);
        assert.deepEqual(response.body, {
            error: { code: "internal_server_error", message: ERROR_MESSAGES.internal_server_error },
        });
        assert.equal(response.headers, undefined);
    }
});

void test("R12: ningun cuerpo contiene cause, pila, nombre de tarea ni payload", () => {
    for (const error of [
        withCause((options) => new ComputeTaskError(options)),
        withCause((options) => new ComputeTimeoutError(options)),
        withCause((options) => new ComputeUnavailableError("saturated", options)),
        withCause((options) => new ComputeUnavailableError("unknown-task", options)),
    ]) {
        const serialized = JSON.stringify(errorToResponse(error));
        assert.ok(!/SECRETSENTINEL|secret\.ts|compute|reports\./i.test(serialized), serialized);
    }
});

async function serveFailing(
    error: Error,
): Promise<{ status: number; retryAfter: string | null; body: string; logs: string }> {
    const app = express();
    app.get("/boom", () => {
        throw error;
    });
    app.use(errorHandler);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("no address");
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
        logged.push(
            args
                .map((arg) => (arg instanceof Error ? `${arg.stack ?? ""}${String(arg.cause)}` : String(arg)))
                .join(" "),
        );
    };
    try {
        const response = await fetch(`http://127.0.0.1:${String(address.port)}/boom`);
        return {
            status: response.status,
            retryAfter: response.headers.get("retry-after"),
            body: await response.text(),
            logs: logged.join("\n"),
        };
    } finally {
        console.error = original;
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    }
}

void test("R12: el manejador de errores emite la cabecera y no registra cause ni pila", async () => {
    const saturated = await serveFailing(withCause((options) => new ComputeUnavailableError("saturated", options)));
    assert.equal(saturated.status, 503);
    assert.equal(saturated.retryAfter, "1");
    const timeout = await serveFailing(withCause((options) => new ComputeTimeoutError(options)));
    assert.equal(timeout.status, 504);
    assert.equal(timeout.retryAfter, null);
    for (const result of [saturated, timeout]) {
        assert.ok(!result.body.includes("SECRETSENTINEL"));
        assert.ok(result.logs.length > 0);
        assert.ok(!/SECRETSENTINEL|secret\.ts| at /.test(result.logs), result.logs);
    }
});

void test("R13: OpenAPI incluye gateway_timeout en el enum de codigos y las respuestas 503 y 504", () => {
    const document = buildOpenApiDocument();
    const error = document.components.schemas.Error as {
        properties: { error: { properties: { code: { enum: string[] } } } };
    };
    assert.ok(error.properties.error.properties.code.enum.includes("gateway_timeout"));
    assert.ok(Object.hasOwn(document.components.responses, "ServiceUnavailable"));
    assert.ok(Object.hasOwn(document.components.responses, "GatewayTimeout"));
});
