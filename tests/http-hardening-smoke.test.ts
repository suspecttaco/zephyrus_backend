import { test } from "node:test";
import assert from "node:assert/strict";
import { startAuthTestApp } from "./support/auth-app-support.js";
import { readJson } from "./helpers.js";

void test("cinco fallos de login dan 401 y el sexto 429 con Retry-After; el health y el 413 llevan las cabeceras de seguridad", async () => {
    const app = await startAuthTestApp();
    try {
        const credentials = { email: "hardening-smoke@example.com", password: "Clave1234", name: "Ana" };
        assert.equal((await app.register(credentials)).status, 201);
        for (let i = 0; i < 5; i += 1) {
            assert.equal((await app.login({ email: credentials.email, password: "Incorrecta99" })).status, 401);
        }
        const blocked = await app.login({ email: credentials.email, password: credentials.password });
        assert.equal(blocked.status, 429);
        const retryAfter = Number(blocked.headers.get("retry-after"));
        assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 900, String(retryAfter));
        assert.equal(((await readJson(blocked)).error as { code: string }).code, "too_many_requests");

        const health = await fetch(`${app.baseURL}/api/v1/health`);
        const oversized = await fetch(`${app.baseURL}/api/v1/auth/login`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ pad: "a".repeat(150_000) }),
        });
        assert.equal(health.status, 200);
        assert.equal(oversized.status, 413);
        for (const response of [health, oversized, blocked]) {
            assert.equal(response.headers.get("x-powered-by"), null);
            assert.equal(response.headers.get("x-content-type-options"), "nosniff");
            assert.equal(response.headers.get("x-frame-options"), "DENY");
        }
    } finally {
        await app.close();
    }
});
