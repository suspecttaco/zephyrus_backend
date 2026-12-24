import { test } from "node:test";
import assert from "node:assert/strict";
import { LoginThrottle } from "../src/application/login-throttle.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import type { Body } from "./support/entities-support.js";
import { withCachedApp } from "./support/cache-http-support.js";
import { seedPrivacyWorld, SECRETS } from "./support/admin-privacy-world.js";
import { directViews, httpViews, VIEWS, viewPath } from "./support/group-view-support.js";
import { manualClock } from "./support/login-throttle-support.js";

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
