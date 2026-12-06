import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LoginThrottle } from "../src/application/login-throttle.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import { startEntitiesApp } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { withCachedApp } from "./support/cache-http-support.js";
import { seedPrivacyWorld, SECRETS } from "./support/admin-privacy-world.js";
import { directViews, httpViews, VIEWS, viewPath } from "./support/group-view-support.js";
import { manualClock } from "./support/login-throttle-support.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.resolve(root, "scripts", "official", "smoke_test.js");
const skip = existsSync(script) ? false : `no existe ${script}`;
const SMOKE_TIMEOUT_MS = 120_000;

// El hijo se mata siempre en finally y la espera tiene plazo: un smoke colgado no deja un proceso huérfano.
async function runOfficialSmoke(
    baseURL: string,
    deliverable: string,
): Promise<{ code: number | null; lines: string[] }> {
    const url = new URL(baseURL);
    const output: string[] = [];
    const child = spawn(process.execPath, [script, `--deliverable=${deliverable}`], {
        env: { ...process.env, HOST: url.hostname, PORT: url.port },
    });
    let timer: NodeJS.Timeout | undefined;
    try {
        child.stdout.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        const code = await Promise.race([
            new Promise<number | null>((resolve, reject) => {
                child.once("error", reject);
                child.once("close", resolve);
            }),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    reject(new Error(`el smoke oficial superó ${String(SMOKE_TIMEOUT_MS)} ms`));
                }, SMOKE_TIMEOUT_MS);
            }),
        ]);
        return { code, lines: output.join("").split("\n") };
    } finally {
        clearTimeout(timer);
        if (child.exitCode === null) {
            const closed = new Promise<void>((resolve) =>
                child.once("close", () => {
                    resolve();
                }),
            );
            child.kill("SIGKILL");
            await closed;
        }
    }
}

const PERSONAL = ["account", "movement", "installment_purchase"];
const rowsOf = (body: Body): Body[] => body.data as Body[];

void test("R17: el administrador solo ve lo propio y lo compartido, y las vistas del hogar coinciden fria y caliente", async () => {
    await withCachedApp({ redis: true }, async (app) => {
        const w = await seedPrivacyWorld(app);
        const { ana, beto, admin, groupId } = w;

        const events = await app.call("GET", "/api/v1/eventos?limit=100", admin);
        assert.equal(events.status, 200);
        assert.ok(rowsOf(events.body).every((event) => !PERSONAL.includes(String(event.aggregate))));
        assert.ok(rowsOf(events.body).length > 0);
        assert.equal(JSON.stringify(events.body).includes(SECRETS.betoAccount), false);
        assert.equal((await app.call("GET", "/api/v1/eventos?agregado=account", admin)).body.total, 0);

        const audit = await app.call("GET", "/api/v1/audit-logs?limit=100", admin);
        assert.equal(audit.status, 200);
        assert.ok(rowsOf(audit.body).every((entry) => !PERSONAL.includes(String(entry.entity))));
        assert.equal((await app.call("GET", "/api/v1/audit-logs?entidad=movement", admin)).body.total, 0);

        const ownEvents = await app.call("GET", "/api/v1/eventos?agregado=account", ana);
        assert.ok(Number(ownEvents.body.total) > 0);

        const cold = await httpViews(app, groupId, ana);
        const hot = await httpViews(app, groupId, ana);
        assert.deepEqual(hot, cold);
        assert.deepEqual(hot, await directViews(app, groupId));
        assert.equal(JSON.stringify(hot).includes("secret"), false);

        const loan = await app.call("POST", "/api/v1/prestamos", ana, {
            groupId,
            lenderId: ana.user.id,
            borrowerId: beto.user.id,
            amountInCents: 4_000,
            description: "prestamo",
        });
        assert.equal(loan.status, 201, JSON.stringify(loan.body));
        const fresh = await httpViews(app, groupId, ana);
        assert.notDeepEqual(fresh, cold);
        assert.deepEqual(fresh, await directViews(app, groupId));
        assert.equal(rowsOf((await app.call("GET", viewPath(groupId, "libreta"), ana)).body).length, 2);
        assert.equal(VIEWS.length, 4);
    });
});

void test("R17: con TRUST_PROXY=1 dos IP distintas llevan contadores de login independientes", async () => {
    const clock = manualClock();
    const throttle = new LoginThrottle(new MemoryLoginAttemptStore(clock.now), {
        maxAttempts: 5,
        maxAttemptsPerIp: 3,
        windowSeconds: 900,
    });
    const app = await startAuthTestApp({ loginThrottle: throttle, overrides: { trustProxy: 1 } });
    try {
        const attempt = (email: string, ip: string) =>
            fetch(`${app.baseURL}/api/v1/auth/login`, {
                method: "POST",
                headers: { "content-type": "application/json", "x-forwarded-for": ip },
                body: JSON.stringify({ email, password: "Incorrecta99" }),
            });
        for (let n = 0; n < 3; n += 1)
            assert.equal((await attempt(`u${String(n)}@example.com`, "198.51.100.1")).status, 401);
        assert.equal((await attempt("otro@example.com", "198.51.100.1")).status, 429);
        assert.equal((await attempt("otro@example.com", "198.51.100.2")).status, 401);
    } finally {
        await app.close();
    }
});

void test(
    "R17: el smoke oficial e5.2 sigue sin fallos con la privacidad del administrador montada",
    { skip },
    async () => {
        const app = await startEntitiesApp();
        try {
            const { code, lines } = await runOfficialSmoke(app.baseURL, "e5.2");
            assert.deepEqual(
                lines.filter((line) => line.includes("[✗ FALLO]")),
                [],
                lines.join("\n"),
            );
            assert.equal(code, 0);
        } finally {
            await app.close();
        }
    },
);
