import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {
    ForbiddenError,
    NotFoundError,
    UnauthenticatedError,
    UnauthorizedGroupActionError,
} from "../src/domain/errors.js";
import { createErrorHandler, errorHandler } from "../src/presentation/error-handlers.js";
import { recordingRecorder } from "./support/security-audit.js";

async function serve(error: Error, options: { recorder?: ReturnType<typeof recordingRecorder>; path?: string } = {}) {
    const app = express();
    app.get("/api/v1/gastos/:id", () => {
        throw error;
    });
    app.use(options.recorder ? createErrorHandler({ securityAudit: options.recorder }) : errorHandler);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("no address");
    const base = `http://127.0.0.1:${String(address.port)}`;
    const id = randomUUID().toUpperCase();
    try {
        const response = await fetch(`${base}${options.path ?? `/api/v1/gastos/${id}?token=secreto&email=a@b.co`}`);
        return { status: response.status, body: await response.text(), id: id.toLowerCase() };
    } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    }
}

void test("R18: errorHandler sin registrador responde igual que createErrorHandler con registrador", async () => {
    const plain = await serve(new ForbiddenError("forbidden"));
    const recorder = recordingRecorder();
    const audited = await serve(new ForbiddenError("forbidden"), { recorder });
    assert.equal(plain.status, 403);
    assert.equal(audited.status, 403);
    assert.equal(plain.body, audited.body);
    assert.equal(recorder.attempts.length, 1);
});

void test("R6: solo los 403 se registran: 401, 404 y 5xx no", async () => {
    for (const error of [new UnauthenticatedError("x"), new NotFoundError("x"), new Error("boom")]) {
        const recorder = recordingRecorder();
        const original = console.error;
        console.error = () => undefined;
        try {
            await serve(error, { recorder });
        } finally {
            console.error = original;
        }
        assert.deepEqual(recorder.attempts, [], error.constructor.name);
    }
});

void test("R6: ForbiddenError usa su motivo y UnauthorizedGroupActionError es not_owner_or_member", async () => {
    const reasons: [Error, string][] = [
        [new ForbiddenError("forbidden", "insufficient_role"), "insufficient_role"],
        [new ForbiddenError("forbidden", "not_owner_or_member"), "not_owner_or_member"],
        [new ForbiddenError("forbidden"), "policy_rule"],
        [new UnauthorizedGroupActionError("x"), "not_owner_or_member"],
    ];
    for (const [error, reason] of reasons) {
        const recorder = recordingRecorder();
        const reply = await serve(error, { recorder });
        assert.equal(reply.status, 403);
        const [attempt] = recorder.attempts;
        assert.equal(attempt.action, "access.denied");
        assert.equal(attempt.reason, reason);
    }
});

void test("R6/R16: resource es metodo y plantilla, sin consulta ni URL cruda, y entityId es el ultimo UUID en minuscula", async () => {
    const recorder = recordingRecorder();
    const reply = await serve(new ForbiddenError("forbidden"), { recorder });
    const [attempt] = recorder.attempts;
    assert.equal(attempt.action, "access.denied");
    assert.equal(attempt.resource, "GET /api/v1/gastos/:id");
    assert.equal(attempt.entityId, reply.id);
    assert.doesNotMatch(JSON.stringify(attempt), /secreto|a@b\.co|token/);
    assert.equal(attempt.actorId, null);
});

void test("R6: una ruta sin plantilla resuelta se registra como unmatched y un parametro no UUID da entityId null", async () => {
    const recorder = recordingRecorder();
    const app = express();
    app.use((_req, _res, next) => {
        next(new ForbiddenError("forbidden"));
    });
    app.use(createErrorHandler({ securityAudit: recorder }));
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("no address");
    try {
        const response = await fetch(`http://127.0.0.1:${String(address.port)}/lo/que/sea?x=1`, { method: "POST" });
        assert.equal(response.status, 403);
    } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    }
    const [attempt] = recorder.attempts;
    assert.equal(attempt.action, "access.denied");
    assert.deepEqual([attempt.resource, attempt.entityId], ["POST /unmatched", null]);
});

void test("R9: la respuesta espera a la traza antes de salir", async () => {
    const order: string[] = [];
    const slow = {
        record: async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            order.push("traza");
        },
    };
    const app = express();
    app.get("/x", () => {
        throw new ForbiddenError("forbidden");
    });
    app.use(createErrorHandler({ securityAudit: slow }));
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("no address");
    try {
        await fetch(`http://127.0.0.1:${String(address.port)}/x`);
        order.push("respuesta");
    } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    }
    assert.deepEqual(order, ["traza", "respuesta"]);
});
