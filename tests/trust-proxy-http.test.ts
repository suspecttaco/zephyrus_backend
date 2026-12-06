import { test } from "node:test";
import assert from "node:assert/strict";
import { LoginThrottle } from "../src/application/login-throttle.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import type { TrustProxySetting } from "../src/infrastructure/security/trust-proxy-config.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import type { AuthTestApp } from "./support/auth-app-support.js";
import { startEntitiesApp } from "./support/entities-support.js";
import { manualClock } from "./support/login-throttle-support.js";

const EMAIL = "ana@example.com";
const CONFIG = { maxAttempts: 5, maxAttemptsPerIp: 3, windowSeconds: 900 };

async function withApp(trustProxy: TrustProxySetting | undefined, body: (app: AuthTestApp) => Promise<void>) {
    const clock = manualClock();
    const throttle = new LoginThrottle(new MemoryLoginAttemptStore(clock.now), CONFIG);
    const app = await startAuthTestApp({
        loginThrottle: throttle,
        ...(trustProxy === undefined ? {} : { overrides: { trustProxy } }),
    });
    try {
        assert.equal((await app.register({ email: EMAIL, password: "Clave1234", name: "Ana" })).status, 201);
        await body(app);
    } finally {
        await app.close();
    }
}

const fail = (app: AuthTestApp, email: string, forwarded?: string): Promise<Response> =>
    fetch(`${app.baseURL}/api/v1/auth/login`, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            ...(forwarded === undefined ? {} : { "x-forwarded-for": forwarded }),
        },
        body: JSON.stringify({ email, password: "Incorrecta99" }),
    });

void test("R10: con trust proxy 1 cada cliente tiene su contador y uno bloqueado no bloquea al otro", async () => {
    await withApp(1, async (app) => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            assert.equal((await fail(app, `u${String(attempt)}@example.com`, "198.51.100.1")).status, 401);
        }
        assert.equal((await fail(app, "otro@example.com", "198.51.100.1")).status, 429);
        assert.equal((await fail(app, "otro@example.com", "198.51.100.2")).status, 401);
    });
});

void test("R10: con trust proxy 1 el par correo-IP se cuenta por la IP del cliente", async () => {
    await withApp(1, async (app) => {
        for (let attempt = 0; attempt < 5; attempt += 1) {
            assert.equal((await fail(app, EMAIL, `198.51.100.${String(10 + attempt)}`)).status, 401);
        }
        assert.equal((await fail(app, EMAIL, "198.51.100.10")).status, 401);
        assert.equal((await fail(app, EMAIL, "198.51.100.10")).status, 401);
    });
});

void test("R10: con trust proxy 1 se toma el ultimo salto: un cliente no escapa anteponiendo IP falsas", async () => {
    await withApp(1, async (app) => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const forged = `203.0.113.${String(attempt)}, 198.51.100.1`;
            assert.equal((await fail(app, `u${String(attempt)}@example.com`, forged)).status, 401);
        }
        assert.equal((await fail(app, "otro@example.com", "9.9.9.9, 198.51.100.1")).status, 429);
    });
});

void test("R10: sin la opcion X-Forwarded-For se ignora y cambiarlo no evade el 429", async () => {
    await withApp(undefined, async (app) => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            assert.equal(
                (await fail(app, `u${String(attempt)}@example.com`, `198.51.100.${String(attempt)}`)).status,
                401,
            );
        }
        assert.equal((await fail(app, "otro@example.com", "203.0.113.200")).status, 429);
        assert.equal((await fail(app, "otro@example.com")).status, 429);
    });
});

void test("R9: createApp sin la opcion deja trust proxy en false", async () => {
    await withApp(undefined, (app) => {
        assert.equal(app.app.get("trust proxy"), false);
        return Promise.resolve();
    });
    await withApp(1, (app) => {
        assert.equal(app.app.get("trust proxy"), 1);
        return Promise.resolve();
    });
});

void test("R10: una cabecera IPv6, vacia o con basura no produce 5xx", async () => {
    await withApp(1, async (app) => {
        const headers = ["2001:db8::1", "", "not-an-ip", "a, b, c", "x".repeat(5000), "::ffff:198.51.100.7"];
        for (const [index, header] of headers.entries()) {
            const reply = await fail(app, `h${String(index)}@example.com`, header);
            assert.ok(reply.status < 500, header.slice(0, 20));
        }
    });
});

void test("R10: la ipAddress de los eventos coincide con la IP del cliente tras el proxy y con basura queda acotada", async () => {
    const app = await startEntitiesApp({ trustProxy: 1 });
    try {
        const who = await app.actor();
        const create = (forwarded: string) =>
            fetch(`${app.baseURL}/api/v1/accounts`, {
                method: "POST",
                headers: {
                    authorization: `Bearer ${who.token}`,
                    "content-type": "application/json",
                    "x-forwarded-for": forwarded,
                },
                body: JSON.stringify({ name: "Cuenta", type: "DEBIT" }),
            });
        assert.equal((await create("203.0.113.9, 198.51.100.77")).status, 201);
        assert.equal((await create("2001:db8::1")).status, 201);
        assert.equal((await create("x".repeat(500))).status, 201);
        const events = await app.repos.eventRepository.readAfter(0, 10);
        const ips = events.map((stored) => stored.event.ipAddress);
        assert.equal(ips[0], "198.51.100.77");
        assert.equal(ips[1], "2001:db8::1");
        assert.ok((ips[2] ?? "").length <= 45);
    } finally {
        await app.close();
    }
});
