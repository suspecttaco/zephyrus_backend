import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { LOG_EVENTS, createLogger } from "../src/application/logging/logger.js";
import { runInRequestScope } from "../src/application/logging/request-scope.js";
import { FailOpenTokenRevocationStore } from "../src/infrastructure/security/fail-open-token-revocation-store.js";
import { MemoryTokenRevocationStore } from "../src/application/memory-token-revocation-store.js";
import { BestEffortSecurityAuditRecorder } from "../src/application/security-audit-recorder.js";
import { SubjectFingerprint } from "../src/application/security-subject-fingerprint.js";
import { logSecurityEvent } from "../src/presentation/security-log.js";
import { captureConsole } from "./support/auth-support.js";
import { brokenSecurityRepository } from "./support/security-audit.js";

const ROOT = join(import.meta.dirname, "..");
const SRC = join(ROOT, "src");

function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? sourceFiles(join(dir, entry.name)) : [join(dir, entry.name)],
    );
}

const files = sourceFiles(SRC).filter((file) => /\.(ts|js)$/.test(file));
const rel = (file: string): string => relative(ROOT, file).split("\\").join("/");
const isComment = (line: string): boolean => /^\s*(\/\/|\*|\/\*)/.test(line);
const codeOf = (file: string): string =>
    readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => !isComment(line))
        .join("\n");

function consoleCalls(file: string): number {
    return (codeOf(file).match(/\bconsole\s*(?:\.|\[)/g) ?? []).length;
}

const CLOSED_CONSOLE_LIST: Record<string, number> = {
    "src/application/logging/logger.ts": 1,
    "src/cluster.js": 4,
    "src/demo-event-loop.js": 3,
    "src/infrastructure/admin/cli/admin.ts": 2,
    "src/infrastructure/mail/cli/authorize.ts": 3,
    "src/infrastructure/mail/cli/check.ts": 3,
    "src/infrastructure/notifications/cli/cutoffs.ts": 2,
    "src/infrastructure/notifications/cli/installment-charges.ts": 2,
    "src/infrastructure/notifications/cli/reconcile.ts": 2,
    "src/infrastructure/notifications/cli/reminders.ts": 2,
    "src/infrastructure/postgres/cli/db.ts": 6,
    "src/infrastructure/projections/cli/rebuild.ts": 2,
    "src/infrastructure/queue/cli/queue.ts": 2,
    "src/infrastructure/retention/cli/purge.ts": 2,
    "src/infrastructure/sessions/cli/purge.ts": 2,
    "src/queue-healthcheck.ts": 2,
};

void test("las llamadas a console de src coinciden con la lista cerrada por archivo", () => {
    const found: Record<string, number> = {};
    for (const file of files) {
        const count = consoleCalls(file);
        if (count > 0) found[rel(file)] = count;
    }
    assert.deepEqual(found, CLOSED_CONSOLE_LIST);
});

void test("presentation, el registrador de auditoría y el logger no llaman a console salvo el sink por omisión", () => {
    const guarded = files.filter((file) => {
        const path = rel(file);
        return (
            path.startsWith("src/presentation/") ||
            path === "src/application/security-audit-recorder.ts" ||
            path.startsWith("src/application/logging/") ||
            path.startsWith("src/infrastructure/security/")
        );
    });
    const allowed = new Set(["src/application/logging/logger.ts"]);
    const offenders = guarded.filter((file) => !allowed.has(rel(file)) && consoleCalls(file) > 0).map(rel);
    assert.deepEqual(offenders, []);
});

void test("los nombres de evento usados en src son exactamente LOG_EVENTS", () => {
    const name = "([a-z]+(?:_[a-z]+)+)";
    const patterns = [
        new RegExp(`\\.(?:debug|info|warn|error)\\(\\s*"${name}"`, "g"),
        new RegExp(`logger\\[[^\\]]*\\]\\(\\s*"${name}"`, "g"),
        new RegExp(`formatLogLine\\(\\s*"[a-z]+",\\s*"${name}"`, "g"),
        new RegExp(`this\\.log\\(\\s*"${name}"`, "g"),
        new RegExp(`event:\\s*"${name}"`, "g"),
    ];
    const used = new Set<string>();
    for (const file of files) {
        const text = codeOf(file);
        for (const pattern of patterns) for (const match of text.matchAll(pattern)) used.add(match[1]);
    }
    assert.deepEqual([...used].sort(), [...LOG_EVENTS].sort());
});

void test("src/middlewares no existe y nadie importa middlewares", () => {
    assert.equal(existsSync(join(SRC, "middlewares")), false);
    const importers = files.filter((file) => /from\s+"[^"]*middlewares\//.test(codeOf(file))).map(rel);
    assert.deepEqual(importers, []);
});

void test("application/logging no importa presentation, infrastructure ni express", () => {
    const logging = files.filter((file) => rel(file).startsWith("src/application/logging/"));
    assert.ok(logging.length >= 3);
    for (const file of logging) {
        assert.doesNotMatch(codeOf(file), /from\s+"[^"]*(presentation|infrastructure|express)/, rel(file));
    }
});

void test("los eventos de seguridad conservan sus campos y suman level y requestId dentro de una petición", () => {
    const capture = captureConsole();
    try {
        runInRequestScope({ requestId: "unif-0000-0001" }, () => {
            logSecurityEvent({ event: "access_denied", userId: "u1", role: "READER", method: "GET", route: "/x/:id" });
            logSecurityEvent({
                event: "role_changed",
                actorId: "a1",
                targetId: "t1",
                previousRole: "MEMBER",
                newRole: "READER",
            });
        });
        logSecurityEvent({ event: "access_denied", method: "GET", route: "unmatched" });
    } finally {
        capture.restore();
    }
    const [denied, changed, outside] = capture
        .output()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.deepEqual(Object.keys(denied), ["at", "level", "event", "userId", "role", "method", "route", "requestId"]);
    assert.equal(denied.level, "info");
    assert.deepEqual(Object.keys(changed), [
        "at",
        "level",
        "event",
        "actorId",
        "targetId",
        "previousRole",
        "newRole",
        "requestId",
    ]);
    assert.equal(changed.level, "info");
    assert.ok(!("requestId" in outside));
});

void test("la revocación degradada sigue entregando una línea a warn con sus campos, level y el requestId de la petición", async () => {
    const lines: string[] = [];
    const store = new FailOpenTokenRevocationStore({
        primary: new MemoryTokenRevocationStore(),
        local: new MemoryTokenRevocationStore(),
        isPrimaryUp: () => false,
        warn: (line) => lines.push(line),
        now: () => new Date("2026-12-01T10:00:00.000Z"),
    });
    await runInRequestScope({ requestId: "unif-0000-0002" }, () => store.isRevoked("jti-1"));
    assert.equal(lines.length, 1);
    assert.deepEqual(JSON.parse(lines[0]), {
        at: "2026-12-01T10:00:00.000Z",
        level: "warn",
        event: "token_revocation_unavailable",
        operation: "check",
        reason: "down",
        requestId: "unif-0000-0002",
    });
});

void test("la bitácora de seguridad que falla emite security_audit_write_failed en nivel error por el logger inyectado", async () => {
    const seen: { level: string; entry: Record<string, unknown> }[] = [];
    const recorder = new BestEffortSecurityAuditRecorder({
        repository: brokenSecurityRepository("throw"),
        fingerprint: SubjectFingerprint.derive({ explicit: "clave-de-auditoria-0123456789" }),
        logger: createLogger({
            write: (level, line) => seen.push({ level, entry: JSON.parse(line) as Record<string, unknown> }),
        }),
    });
    await recorder.record({
        action: "auth.login_failed",
        ipAddress: "192.0.2.1",
        reason: "bad_password",
        identifier: "ana@example.test",
        actorId: null,
    });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].level, "error");
    assert.equal(seen[0].entry.event, "security_audit_write_failed");
    assert.equal(seen[0].entry.level, "error");
});
