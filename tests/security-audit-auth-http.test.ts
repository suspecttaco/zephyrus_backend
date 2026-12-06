import { test } from "node:test";
import assert from "node:assert/strict";
import { LoginThrottle } from "../src/application/login-throttle.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { BestEffortSecurityAuditRecorder } from "../src/application/security-audit-recorder.js";
import { SubjectFingerprint } from "../src/application/security-subject-fingerprint.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import type { AuthTestApp } from "./support/auth-app-support.js";
import { readJson } from "./helpers.js";
import { allSecurity, brokenSecurityRepository } from "./support/security-audit.js";

const EMAIL = "ana.secreta@example.com";
const PASSWORD = "ClaveSecreta1234";
const WRONG = "IncorrectaSecreta99";
const KEY = "clave-de-auditoria-0123456789";
const fingerprint = SubjectFingerprint.derive({ explicit: KEY });

const rowsOf = async (app: AuthTestApp) => (await allSecurity(app.repos.auditLogRepository)).map(({ entry }) => entry);

async function withApp(
    body: (app: AuthTestApp) => Promise<void>,
    options: Parameters<typeof startAuthTestApp>[0] = {},
): Promise<void> {
    const app = await startAuthTestApp({
        ...options,
        overrides: { securityAuditSubjectKey: KEY, ...options.overrides },
    });
    try {
        await body(app);
    } finally {
        await app.close();
    }
}

const register = (app: AuthTestApp, email = EMAIL) => app.register({ email, password: PASSWORD, name: "Ana" });

void test("R4: un login valido deja login_succeeded con el usuario y la IP del socket", async () => {
    await withApp(async (app) => {
        const registered = await register(app);
        const user = ((await readJson(registered)) as { user: { id: string } }).user;
        const reply = await app.login({ email: EMAIL, password: PASSWORD });
        assert.equal(reply.status, 200);
        const rows = await rowsOf(app);
        const login = rows.find((entry) => entry.action === "auth.login_succeeded");
        assert.ok(login);
        assert.deepEqual(
            [login.actorId, login.ipAddress, login.outcome, login.subject],
            [user.id, "127.0.0.1", "success", null],
        );
    });
});

void test("R4: correo inexistente y clave incorrecta dejan motivos distintos pero el cliente recibe 401 identicos", async () => {
    await withApp(async (app) => {
        const registered = await register(app);
        const user = ((await readJson(registered)) as { user: { id: string } }).user;
        const unknown = await app.login({ email: "ghost@example.com", password: WRONG });
        const wrong = await app.login({ email: EMAIL, password: WRONG });
        assert.equal(unknown.status, 401);
        assert.equal(wrong.status, 401);
        assert.deepEqual(await readJson(unknown), await readJson(wrong));
        const picked = (response: Response) => [
            response.headers.get("www-authenticate"),
            response.headers.get("content-type"),
        ];
        assert.deepEqual(picked(unknown), picked(wrong));
        const failures = (await rowsOf(app)).filter((entry) => entry.action === "auth.login_failed");
        assert.deepEqual(
            failures.map((entry) => [entry.reason, entry.actorId, entry.subject, entry.outcome]),
            [
                ["unknown_subject", null, fingerprint.of("ghost@example.com"), "failure"],
                ["bad_password", user.id, fingerprint.of(EMAIL), "failure"],
            ],
        );
    });
});

void test("R4: el umbral del throttle responde 429 con Retry-After y deja login_throttled", async () => {
    const throttle = new LoginThrottle(new MemoryLoginAttemptStore(), {
        maxAttempts: 3,
        maxAttemptsPerIp: 50,
        windowSeconds: 900,
    });
    await withApp(
        async (app) => {
            await register(app);
            for (let i = 0; i < 3; i += 1)
                assert.equal((await app.login({ email: EMAIL, password: WRONG })).status, 401);
            const blocked = await app.login({ email: EMAIL, password: PASSWORD });
            assert.equal(blocked.status, 429);
            assert.equal(blocked.headers.get("retry-after"), "900");
            const throttled = (await rowsOf(app)).filter((entry) => entry.action === "auth.login_throttled");
            assert.equal(throttled.length, 1);
            assert.deepEqual(
                [throttled[0].reason, throttled[0].outcome, throttled[0].actorId, throttled[0].subject],
                ["rate_limited", "throttled", null, fingerprint.of(EMAIL)],
            );
        },
        { loginThrottle: throttle },
    );
});

void test("R5: registro valido y correo repetido dejan register_succeeded y register_failed/email_taken", async () => {
    await withApp(async (app) => {
        const created = await register(app);
        assert.equal(created.status, 201);
        const duplicate = await register(app, EMAIL.toUpperCase());
        assert.equal(duplicate.status, 409);
        assert.equal((await register(app, "no-es-un-correo")).status, 400);
        const rows = await rowsOf(app);
        assert.deepEqual(
            rows.map((entry) => [entry.action, entry.reason, entry.ipAddress]),
            [
                ["auth.register_succeeded", null, "127.0.0.1"],
                ["auth.register_failed", "email_taken", "127.0.0.1"],
            ],
        );
        assert.equal(rows[0].actorId, ((await readJson(created)) as { user: { id: string } }).user.id);
        assert.equal(rows[1].subject, fingerprint.of(EMAIL));
        assert.equal(rows[1].actorId, null);
    });
});

void test("R3/R16: ningun campo de ninguna fila contiene el correo, la clave ni el token", async () => {
    await withApp(async (app) => {
        const created = await register(app);
        const token = ((await readJson(created)) as { accessToken: string }).accessToken;
        await app.login({ email: EMAIL, password: WRONG });
        await app.login({ email: "ghost.secreto@example.com", password: WRONG });
        await register(app);
        const dump = JSON.stringify(await rowsOf(app));
        for (const secret of [EMAIL, "ana.secreta", "example.com", PASSWORD, WRONG, token, "ghost.secreto"]) {
            assert.ok(!dump.includes(secret), secret);
        }
    });
});

void test("R4/R10: 6 clientes rotando correos ocupan a lo sumo los topes y el 429 conserva Retry-After", async () => {
    const throttle = new LoginThrottle(new MemoryLoginAttemptStore(), {
        maxAttempts: 5,
        maxAttemptsPerIp: 20,
        windowSeconds: 900,
    });
    await withApp(
        async (app) => {
            const statuses: number[] = [];
            for (let i = 0; i < 60; i += 1) {
                const reply = await app.login({ email: `rotativo${String(i)}@example.com`, password: WRONG });
                statuses.push(reply.status);
                if (reply.status === 429) assert.equal(reply.headers.get("retry-after"), "900");
            }
            assert.equal(statuses.filter((status) => status === 401).length, 20);
            assert.equal(statuses.filter((status) => status === 429).length, 40);
            const rows = await rowsOf(app);
            assert.ok(rows.length <= 30 + 2, String(rows.length));
            assert.ok(
                rows.some((entry) => entry.action === "security.audit_suppressed" && entry.reason === "burst_ip"),
            );
            const markers = rows.filter((entry) => entry.action === "security.audit_suppressed");
            assert.equal(
                new Set(markers.map((entry) => `${entry.reason ?? ""}${entry.resource ?? ""}`)).size,
                markers.length,
            );
        },
        { loginThrottle: throttle },
    );
});

void test("R10: el LoginThrottle ve los mismos contadores con y sin registro de auditoria", async () => {
    const run = async (overrides: Parameters<typeof startAuthTestApp>[0] extends infer T ? T : never) => {
        const store = new MemoryLoginAttemptStore();
        const throttle = new LoginThrottle(store, { maxAttempts: 5, maxAttemptsPerIp: 20, windowSeconds: 900 });
        const keys: string[] = [];
        const original = store.increment.bind(store);
        store.increment = (key, ttl) => {
            keys.push(key);
            return original(key, ttl);
        };
        const options = { ...(overrides as object), loginThrottle: throttle };
        let statuses: number[] = [];
        await withApp(async (app) => {
            await register(app);
            statuses = [];
            for (let i = 0; i < 8; i += 1) statuses.push((await app.login({ email: EMAIL, password: WRONG })).status);
        }, options);
        return { keys, statuses };
    };
    const noop = await run({
        overrides: { securityAuditRecorder: { record: () => Promise.resolve() } },
    });
    const real = await run({});
    assert.deepEqual(real, noop);
});

void test("R9: con el repositorio roto login y registro conservan 401, 429, 200, 201 y 409", async () => {
    const repository = brokenSecurityRepository("throw");
    const recorder = new BestEffortSecurityAuditRecorder({ repository, fingerprint });
    const throttle = new LoginThrottle(new MemoryLoginAttemptStore(), {
        maxAttempts: 2,
        maxAttemptsPerIp: 20,
        windowSeconds: 900,
    });
    const original = console.error;
    console.error = () => undefined;
    try {
        await withApp(
            async (app) => {
                assert.equal((await register(app)).status, 201);
                assert.equal((await register(app)).status, 409);
                assert.equal((await app.login({ email: EMAIL, password: PASSWORD })).status, 200);
                assert.equal((await app.login({ email: EMAIL, password: WRONG })).status, 401);
                assert.equal((await app.login({ email: EMAIL, password: WRONG })).status, 401);
                assert.equal((await app.login({ email: EMAIL, password: PASSWORD })).status, 429);
                assert.equal(repository.calls, 6);
            },
            { loginThrottle: throttle, overrides: { securityAuditRecorder: recorder } },
        );
    } finally {
        console.error = original;
    }
});

void test("R4: el controlador pasa la IP normalizada y la del throttle sigue siendo la de texto", async () => {
    const seen: string[] = [];
    const store = new MemoryLoginAttemptStore();
    const original = store.read.bind(store);
    store.read = (key) => {
        seen.push(key);
        return original(key);
    };
    const throttle = new LoginThrottle(store, { maxAttempts: 5, maxAttemptsPerIp: 20, windowSeconds: 900 });
    await withApp(
        async (app) => {
            await register(app);
            await app.login({ email: EMAIL, password: WRONG });
            const [row] = (await rowsOf(app)).filter((entry) => entry.action === "auth.login_failed");
            assert.equal(row.ipAddress, "127.0.0.1");
            assert.ok(seen.length > 0);
        },
        { loginThrottle: throttle },
    );
});
