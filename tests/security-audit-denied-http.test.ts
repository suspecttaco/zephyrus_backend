import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { BestEffortSecurityAuditRecorder } from "../src/application/security-audit-recorder.js";
import { SubjectFingerprint } from "../src/application/security-subject-fingerprint.js";
import { UserRole } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";
import type { EntitiesApp } from "./support/entities-support.js";
import { allEntries, allEvents } from "./support/audit-log.js";
import { allSecurity, brokenSecurityRepository } from "./support/security-audit.js";

async function denied(app: EntitiesApp) {
    return (await allSecurity(app.repos.auditLogRepository)).filter(
        (record) => record.entry.action === "access.denied",
    );
}

void test("R6: un rol insuficiente deja access.denied/insufficient_role con actor, IP, plantilla y sin consulta", async () => {
    await withEntities(async (app) => {
        const reader = await app.actor(UserRole.READER);
        const reply = await app.call("POST", "/api/v1/gastos?token=secreto&correo=ana@example.com", reader, {});
        assert.equal(reply.status, 403);
        const [record] = await denied(app);
        assert.equal(record.entry.reason, "insufficient_role");
        assert.equal(record.entry.outcome, "denied");
        assert.equal(record.entry.actorId, reader.user.id);
        assert.equal(record.entry.resource, "POST /api/v1/gastos");
        assert.equal(record.entry.entityId, null);
        assert.match(record.entry.ipAddress ?? "", /^127\.0\.0\.1$/);
        assert.doesNotMatch(JSON.stringify(record.entry.toProps()), /secreto|ana@example\.com|token|correo/);
    });
});

void test("R6/R16: un miembro contra /bitacora deja insufficient_role y el 403 es identico con y sin entradas", async () => {
    await withEntities(async (app) => {
        const member = await app.actor(UserRole.MEMBER);
        const first = await app.call("GET", "/api/v1/bitacora", member);
        const second = await app.call("GET", "/api/v1/bitacora", member);
        assert.equal(first.status, 403);
        assert.deepEqual(second.body, first.body);
        const records = await denied(app);
        assert.equal(records.length, 2);
        assert.deepEqual(
            records.map((record) => [record.entry.reason, record.entry.resource]),
            [
                ["insufficient_role", "GET /api/v1/bitacora"],
                ["insufficient_role", "GET /api/v1/bitacora"],
            ],
        );
    });
});

void test("R6: un hogar ajeno deja not_owner_or_member con el UUID del hogar en minuscula", async () => {
    await withEntities(async (app) => {
        const owner = await app.actor(UserRole.MEMBER);
        const stranger = await app.actor(UserRole.MEMBER);
        const group = await app.seedGroup(owner.user);
        const reply = await app.call("GET", `/api/v1/grupohogares/${group.id.toUpperCase()}`, stranger);
        assert.equal(reply.status, 403);
        const [record] = await denied(app);
        assert.equal(record.entry.reason, "not_owner_or_member");
        assert.equal(record.entry.resource, "GET /api/v1/grupohogares/:id");
        assert.equal(record.entry.entityId, group.id);
        assert.equal(record.entry.actorId, stranger.user.id);
    });
});

void test("R6: un recurso ajeno deja not_owner_or_member y el cuerpo del 403 es el de siempre", async () => {
    await withEntities(async (app) => {
        const owner = await app.actor(UserRole.MEMBER);
        const stranger = await app.actor(UserRole.MEMBER);
        const group = await app.seedGroup(owner.user);
        const expense = await app.seedExpense({ group, paidBy: owner.user });
        const reply = await app.call("GET", `/api/v1/gastos/${expense.id}`, stranger);
        assert.equal(reply.status, 403);
        assert.deepEqual(reply.body, {
            error: { code: "forbidden", message: "You are not allowed to perform this action." },
        });
        const [record] = await denied(app);
        assert.deepEqual(
            [record.entry.reason, record.entry.resource, record.entry.entityId],
            ["not_owner_or_member", "GET /api/v1/gastos/:id", expense.id],
        );
    });
});

void test("R6: un id inexistente para un miembro es 403 y deja la fila, también para el administrador del sistema; un 404 de ruta no deja fila", async () => {
    await withEntities(async (app) => {
        const member = await app.actor(UserRole.MEMBER);
        assert.equal((await app.call("GET", `/api/v1/gastos/${randomUUID()}`, member)).status, 403);
        assert.equal((await denied(app)).length, 1);
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        assert.equal((await app.call("GET", `/api/v1/gastos/${randomUUID()}`, admin)).status, 403);
        assert.equal((await app.call("GET", "/api/v1/no-existe", admin)).status, 404);
        assert.equal((await app.call("GET", "/api/v1/bitacora")).status, 401);
        assert.equal((await denied(app)).length, 2);
    });
});

void test("R6: los 401, 404, 400 y 409 no dejan fila access.denied", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        await app.call("GET", "/api/v1/bitacora");
        await app.call("GET", "/api/v1/bitacora?foo=1", admin);
        await app.call("GET", "/api/v1/ruta-inexistente", admin);
        await app.call("POST", "/api/v1/auth/register", undefined, { email: "x" });
        assert.equal((await allSecurity(app.repos.auditLogRepository)).length, 0);
    });
});

void test("R7/R8: un 403 no crea eventos ni entradas de dominio", async () => {
    await withEntities(async (app) => {
        const reader = await app.actor(UserRole.READER);
        const eventsBefore = (await allEvents(app.repos.eventRepository)).length;
        const entriesBefore = (await allEntries(app.repos.auditLogRepository)).length;
        await app.call("POST", "/api/v1/gastos", reader, {});
        assert.equal((await allEvents(app.repos.eventRepository)).length, eventsBefore);
        assert.equal((await allEntries(app.repos.auditLogRepository)).length, entriesBefore);
        assert.equal((await denied(app)).length, 1);
    });
});

void test("R9: con el repositorio de seguridad roto el 403 conserva estado y cuerpo y no se retrasa mas del tope", async () => {
    const repository = brokenSecurityRepository("never");
    const recorder = () => {
        return new BestEffortSecurityAuditRecorder({
            repository,
            fingerprint: SubjectFingerprint.derive({}),
            writeTimeoutMs: 100,
        });
    };
    await withEntities(
        async (app) => {
            const reader = await app.actor(UserRole.READER);
            const original = console.error;
            console.error = () => undefined;
            const started = Date.now();
            try {
                const reply = await app.call("POST", "/api/v1/gastos", reader, {});
                assert.equal(reply.status, 403);
                assert.deepEqual(reply.body, {
                    error: { code: "forbidden", message: "You are not allowed to perform this action." },
                });
                assert.ok(Date.now() - started < 1500);
            } finally {
                console.error = original;
            }
            assert.equal(repository.calls, 1);
        },
        () => ({ securityAuditRecorder: recorder() }),
    );
});
