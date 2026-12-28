import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLogger } from "../src/application/logging/logger.js";
import { SecurityAuditLimiter } from "../src/application/security-audit-limiter.js";
import {
    BestEffortSecurityAuditRecorder,
    noopSecurityAuditRecorder,
} from "../src/application/security-audit-recorder.js";
import type { SecurityAttempt } from "../src/application/security-audit-recorder.js";
import { SubjectFingerprint } from "../src/application/security-subject-fingerprint.js";
import { InMemoryAuditLogRepository } from "../src/infrastructure/memory/in-memory-audit-log-repository.js";
import { allSecurity, brokenSecurityRepository } from "./support/security-audit.js";

const KEY = "clave-de-auditoria-0123456789";
const EMAIL = "ana.secreta@example.com";
const fingerprint = SubjectFingerprint.derive({ explicit: KEY });
const NOW = new Date("2026-11-22T12:00:00.000Z");

function memoryRecorder(options: { limiter?: SecurityAuditLimiter } = {}) {
    const repository = new InMemoryAuditLogRepository();
    const recorder = new BestEffortSecurityAuditRecorder({
        repository,
        fingerprint,
        clock: () => NOW,
        logger: createLogger({ clock: () => NOW }),
        ...options,
    });
    return { repository, recorder };
}

async function captureConsole<T>(body: () => Promise<T>): Promise<{ result: T; lines: string[] }> {
    const lines: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
    };
    try {
        return { result: await body(), lines };
    } finally {
        console.error = original;
    }
}

void test("R2/R3: cada accion deja una entrada con sus campos, huella del sujeto y sin correo", async () => {
    const { repository, recorder } = memoryRecorder();
    const actor = randomUUID();
    const entity = randomUUID();
    const attempts: SecurityAttempt[] = [
        { action: "auth.login_succeeded", ipAddress: "10.0.0.1", actorId: actor },
        {
            action: "auth.login_failed",
            ipAddress: "10.0.0.1",
            reason: "bad_password",
            identifier: EMAIL,
            actorId: actor,
        },
        { action: "auth.login_failed", ipAddress: null, reason: "unknown_subject", identifier: EMAIL, actorId: null },
        { action: "auth.login_throttled", ipAddress: "10.0.0.1", identifier: EMAIL },
        { action: "auth.register_succeeded", ipAddress: "10.0.0.1", actorId: actor },
        { action: "auth.register_failed", ipAddress: "10.0.0.1", identifier: EMAIL },
        {
            action: "access.denied",
            ipAddress: "10.0.0.1",
            actorId: actor,
            reason: "not_owner_or_member",
            resource: "GET /api/v1/gastos/:id",
            entityId: entity,
        },
    ];
    for (const attempt of attempts) await recorder.record(attempt);
    const stored = (await allSecurity(repository)).map((record) => record.entry);
    assert.deepEqual(
        stored.map((entry) => [entry.action, entry.outcome, entry.reason, entry.actorId, entry.ipAddress]),
        [
            ["auth.login_succeeded", "success", null, actor, "10.0.0.1"],
            ["auth.login_failed", "failure", "bad_password", actor, "10.0.0.1"],
            ["auth.login_failed", "failure", "unknown_subject", null, null],
            ["auth.login_throttled", "throttled", "rate_limited", null, "10.0.0.1"],
            ["auth.register_succeeded", "success", null, actor, "10.0.0.1"],
            ["auth.register_failed", "failure", "email_taken", null, "10.0.0.1"],
            ["access.denied", "denied", "not_owner_or_member", actor, "10.0.0.1"],
        ],
    );
    assert.equal(stored[1].subject, fingerprint.of(EMAIL));
    assert.equal(stored[0].subject, null);
    assert.equal(stored[6].resource, "GET /api/v1/gastos/:id");
    assert.equal(stored[6].entityId, entity);
    assert.doesNotMatch(JSON.stringify(stored), /ana\.secreta|example\.com/);
});

void test("R10: una rafaga deja el tope por clave mas un unico marcador con la accion suprimida", async () => {
    const { repository, recorder } = memoryRecorder();
    for (let i = 0; i < 12; i += 1) {
        await recorder.record({
            action: "auth.login_failed",
            ipAddress: "10.0.0.1",
            reason: "bad_password",
            identifier: EMAIL,
            actorId: null,
        });
    }
    const stored = (await allSecurity(repository)).map((record) => record.entry);
    assert.equal(stored.length, 6);
    const markers = stored.filter((entry) => entry.action === "security.audit_suppressed");
    assert.equal(markers.length, 1);
    assert.deepEqual(
        [markers[0].reason, markers[0].resource, markers[0].outcome],
        ["burst_key", "auth.login_failed", "suppressed"],
    );
});

void test("R10: con el tope global agotado no se escribe nada y sale una unica linea de consola", async () => {
    const limiter = new SecurityAuditLimiter(
        { windowSeconds: 60, perKey: 5, perIp: 30, global: 2, maxKeys: 100, noisePerDay: 2000 },
        () => NOW,
    );
    const { repository, recorder } = memoryRecorder({ limiter });
    const { lines } = await captureConsole(async () => {
        for (let i = 0; i < 6; i += 1) {
            await recorder.record({
                action: "auth.login_throttled",
                ipAddress: `10.0.0.${String(i)}`,
                identifier: EMAIL,
            });
        }
    });
    assert.equal((await allSecurity(repository)).length, 2);
    assert.equal(lines.length, 1);
    assert.doesNotMatch(lines[0], /10\.0\.0|ana\.secreta/);
});

void test("R9: un repositorio que lanza, rechaza tarde o nunca resuelve no hace rechazar a record y deja linea de respaldo sin datos sensibles", async () => {
    for (const mode of ["throw", "reject-late", "never"] as const) {
        const repository = brokenSecurityRepository(mode);
        const recorder = new BestEffortSecurityAuditRecorder({
            repository,
            fingerprint,
            clock: () => NOW,
            logger: createLogger({ clock: () => NOW }),
            writeTimeoutMs: 50,
        });
        const actor = randomUUID();
        const { lines } = await captureConsole(() =>
            recorder.record({
                action: "auth.login_failed",
                ipAddress: "192.168.7.7",
                reason: "bad_password",
                identifier: EMAIL,
                actorId: actor,
            }),
        );
        assert.equal(repository.calls, 1);
        assert.equal(lines.length, 1, mode);
        const line = JSON.parse(lines[0]) as Record<string, unknown>;
        assert.deepEqual(Object.keys(line).sort(), [
            "action",
            "actorId",
            "at",
            "error",
            "event",
            "level",
            "outcome",
            "reason",
        ]);
        assert.equal(line.event, "security_audit_write_failed");
        assert.equal(line.actorId, actor);
        assert.equal(line.at, NOW.toISOString());
        assert.doesNotMatch(lines[0], /192\.168|ana\.secreta|example\.com|[0-9a-f]{16}"/);
    }
    // El rechazo tardio posterior al tope no queda como promesa sin manejar.
    await new Promise((resolve) => setTimeout(resolve, 80));
});

void test("R9: una entrada que no pasa la validacion tampoco rechaza", async () => {
    const { recorder } = memoryRecorder();
    const { result, lines } = await captureConsole(() =>
        recorder
            .record({
                action: "access.denied",
                ipAddress: "10.0.0.1",
                actorId: null,
                reason: "policy_rule",
                resource: "GET /x?token=abc",
                entityId: null,
            })
            .then(() => "ok"),
    );
    assert.equal(result, "ok");
    assert.equal(lines.length, 1);
    assert.doesNotMatch(lines[0], /token=abc/);
});

void test("R9: el temporizador se cancela tras una escritura correcta", async () => {
    const { recorder } = memoryRecorder();
    const before = process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
    await recorder.record({ action: "auth.login_succeeded", ipAddress: null, actorId: randomUUID() });
    const after = process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
    assert.ok(after <= before);
});

void test("R9: el registrador nulo resuelve sin hacer nada", async () => {
    await noopSecurityAuditRecorder.record({ action: "auth.login_succeeded", ipAddress: null, actorId: randomUUID() });
});
