import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { AuditedRefresh } from "../src/application/audited-refresh.js";
import { TooManyAttemptsError } from "../src/domain/errors.js";
import { hashRefreshToken } from "../src/domain/refresh-token.js";
import { allSecurity, brokenSecurityRepository, recordingRecorder } from "./support/security-audit.js";
import { startRefreshApp } from "./support/refresh-http.js";
import { captureConsole } from "./support/auth-support.js";

void test("R14: el reuso registra auth.refresh_reuse_detected con resultado failure, sin motivo, actor y sin token", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        const token = body.refreshToken as string;
        await app.refresh({ refreshToken: token });
        app.clock.advance(60);
        assert.equal((await app.refresh({ refreshToken: token })).status, 401);

        const entries = (await allSecurity(app.repos.auditLogRepository)).filter(
            (record) => record.entry.action === "auth.refresh_reuse_detected",
        );
        assert.equal(entries.length, 1);
        const { entry } = entries[0];
        assert.equal(entry.outcome, "failure");
        assert.equal(entry.reason, null);
        assert.equal(entry.actorId, (body.user as { id: string }).id);
        assert.equal(entry.entity, "auth");
        assert.ok(!inspect(entry, { depth: 6 }).includes(token));
        assert.ok(!inspect(entry, { depth: 6 }).includes(hashRefreshToken(token)));
    } finally {
        await app.close();
    }
});

void test("R14: superar el limite registra auth.refresh_throttled con resultado throttled y motivo rate_limited", async () => {
    const app = await startRefreshApp({ rateLimit: { maxAttempts: 1, windowSeconds: 900 } });
    try {
        await app.refresh({ refreshToken: "a".repeat(43) });
        assert.equal((await app.refresh({ refreshToken: "b".repeat(43) })).status, 429);
        const throttled = (await allSecurity(app.repos.auditLogRepository)).filter(
            (record) => record.entry.action === "auth.refresh_throttled",
        );
        assert.equal(throttled.length, 1);
        assert.equal(throttled[0].entry.outcome, "throttled");
        assert.equal(throttled[0].entry.reason, "rate_limited");
        assert.equal(throttled[0].entry.actorId, null);
        assert.equal(throttled[0].entry.subject, null);
    } finally {
        await app.close();
    }
});

void test("R14: las renovaciones correctas, los 409, los 401 simples y los logout no se auditan", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        const before = (await allSecurity(app.repos.auditLogRepository)).length;
        const renewed = (await (await app.refresh({ refreshToken: body.refreshToken })).json()) as {
            refreshToken: string;
        };
        await app.refresh({ refreshToken: body.refreshToken });
        await app.refresh({ refreshToken: "c".repeat(43) });
        await app.revoke({ refreshToken: renewed.refreshToken });
        await app.logoutWith(body.accessToken as string, { refreshToken: renewed.refreshToken });
        assert.equal((await allSecurity(app.repos.auditLogRepository)).length, before);
    } finally {
        await app.close();
    }
});

void test("R14: si la bitacora falla o se cuelga la respuesta de reuso y de 429 no cambia", async () => {
    const capture = captureConsole();
    for (const mode of ["throw", "reject-late"] as const) {
        const broken = brokenSecurityRepository(mode);
        const app = await startRefreshApp({
            rateLimit: { maxAttempts: 1, windowSeconds: 900 },
            startOptions: { overrides: { securityAuditRepository: broken } },
        });
        try {
            const { body } = await app.signUp();
            await app.refresh({ refreshToken: body.refreshToken });
            app.clock.advance(60);
            assert.equal((await app.refresh({ refreshToken: body.refreshToken })).status, 401, mode);
            assert.equal((await app.refresh({ refreshToken: body.refreshToken })).status, 429, mode);
            assert.ok(broken.calls >= 2, mode);
        } finally {
            await app.close();
        }
    }
    capture.restore();
    assert.match(capture.output(), /security_audit_write_failed/);
});

void test("R14: AuditedRefresh solo audita el reuso con dueno y deja pasar el resto de resultados", async () => {
    const recorder = recordingRecorder();
    const outcomes = [
        { kind: "denied", reason: "reuse", ownerId: "owner" },
        { kind: "denied", reason: "reuse", ownerId: null },
        { kind: "denied", reason: "expired", ownerId: "owner" },
        { kind: "conflict" },
    ] as const;
    let index = 0;
    const audited = new AuditedRefresh({ execute: () => Promise.resolve(outcomes[index++]) }, recorder);
    for (const expected of outcomes) {
        assert.deepEqual(await audited.execute({ refreshToken: "t", ip: "1.1.1.1", ipAddress: "1.1.1.1" }), expected);
    }
    assert.deepEqual(recorder.attempts, [
        { action: "auth.refresh_reuse_detected", ipAddress: "1.1.1.1", actorId: "owner" },
    ]);
});

void test("R14: AuditedRefresh audita el 429 y vuelve a lanzarlo", async () => {
    const recorder = recordingRecorder();
    const audited = new AuditedRefresh({ execute: () => Promise.reject(new TooManyAttemptsError(30)) }, recorder);
    await assert.rejects(
        () => audited.execute({ refreshToken: "t", ip: "1.1.1.1", ipAddress: null }),
        TooManyAttemptsError,
    );
    assert.deepEqual(recorder.attempts, [{ action: "auth.refresh_throttled", ipAddress: null }]);
});
