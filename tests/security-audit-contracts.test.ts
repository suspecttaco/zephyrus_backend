import { test } from "node:test";
import assert from "node:assert/strict";
import { LoginThrottle } from "../src/application/login-throttle.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { noopSecurityAuditRecorder } from "../src/application/security-audit-recorder.js";
import { UserRole } from "../src/domain/enums.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import { withEntities } from "./support/entities-support.js";

interface Snapshot {
    status: number;
    headers: [string, string][];
    body: string;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const JWT = /[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;
const VOLATILE = new Set(["date", "etag", "content-length", "keep-alive", "connection"]);

async function snapshot(response: Response): Promise<Snapshot> {
    const body = (await response.text())
        .replace(UUID, "<uuid>")
        .replace(JWT, "<jwt>")
        .replace(/"refreshToken":"[A-Za-z0-9_-]{43}"/g, '"refreshToken":"<refresh>"')
        .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<ts>");
    const headers = [...response.headers.entries()]
        .filter(([name]) => !VOLATILE.has(name))
        .map(([name, value]) => [name, value.replace(UUID, "<uuid>").replace(JWT, "<jwt>")] as [string, string])
        .sort(([a], [b]) => a.localeCompare(b));
    return { status: response.status, headers, body };
}

async function authScenario(recorderMode: "real" | "noop"): Promise<Snapshot[]> {
    const throttle = new LoginThrottle(new MemoryLoginAttemptStore(), {
        maxAttempts: 3,
        maxAttemptsPerIp: 20,
        windowSeconds: 900,
    });
    const app = await startAuthTestApp({
        loginThrottle: throttle,
        overrides: recorderMode === "noop" ? { securityAuditRecorder: noopSecurityAuditRecorder } : {},
    });
    try {
        const credentials = { email: "ana@example.com", password: "Clave1234" };
        const out: Snapshot[] = [];
        out.push(await snapshot(await app.register({ ...credentials, name: "Ana" })));
        out.push(await snapshot(await app.register({ ...credentials, name: "Ana" })));
        out.push(await snapshot(await app.register({ email: "x" })));
        out.push(await snapshot(await app.login(credentials)));
        out.push(await snapshot(await app.login({ ...credentials, email: "ghost@example.com" })));
        for (let i = 0; i < 3; i += 1)
            out.push(await snapshot(await app.login({ ...credentials, password: "Incorrecta99" })));
        out.push(await snapshot(await app.login(credentials)));
        out.push(await snapshot(await app.login({ email: 7 })));
        return out;
    } finally {
        await app.close();
    }
}

void test("R17: login y registro conservan estado, cuerpo y cabeceras con el registrador real y con el nulo", async () => {
    const real = await authScenario("real");
    const noop = await authScenario("noop");
    assert.deepEqual(real, noop);
    assert.deepEqual(
        real.map((reply) => reply.status),
        [201, 409, 400, 200, 401, 401, 401, 401, 429, 400],
    );
    assert.ok(real[8].headers.some(([name, value]) => name === "retry-after" && value === "900"));
    assert.deepEqual(real[4].body, real[5].body);
});

async function forbiddenScenario(recorderMode: "real" | "noop"): Promise<Snapshot[]> {
    const out: Snapshot[] = [];
    await withEntities(
        async (app) => {
            const reader = await app.actor(UserRole.READER, "lector@example.com");
            const owner = await app.actor(UserRole.MEMBER, "dueno@example.com");
            const stranger = await app.actor(UserRole.MEMBER, "ajeno@example.com");
            const group = await app.seedGroup(owner.user);
            const send = async (method: string, path: string, token: string, body?: unknown) =>
                snapshot(await app.send(method, path, { token, body }));
            out.push(await send("POST", "/api/v1/gastos", reader.token, {}));
            out.push(await send("GET", "/api/v1/audit-logs", stranger.token));
            out.push(await send("GET", `/api/v1/grupohogares/${group.id}`, stranger.token));
        },
        recorderMode === "noop" ? { securityAuditRecorder: noopSecurityAuditRecorder } : {},
    );
    return out;
}

void test("R17: todo 403 conserva estado, cuerpo y cabeceras con el registrador real y con el nulo", async () => {
    const real = await forbiddenScenario("real");
    const noop = await forbiddenScenario("noop");
    assert.deepEqual(real, noop);
    for (const reply of real) {
        assert.equal(reply.status, 403);
        assert.match(reply.body, /"code":"forbidden"/);
    }
});
