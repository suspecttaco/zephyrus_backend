import { test } from "node:test";
import assert from "node:assert/strict";
import { startRefreshApp } from "./support/refresh-http.js";

const ALLOWED = "http://localhost:3000";

async function preflight(baseURL: string, origin: string): Promise<Response> {
    return fetch(`${baseURL}/api/v1/auth/refresh-token`, {
        method: "OPTIONS",
        headers: { origin, "access-control-request-method": "POST" },
    });
}

void test("R3: por defecto no hay Access-Control-Allow-Credentials en ninguna respuesta", async () => {
    const app = await startRefreshApp();
    try {
        const simple = await fetch(`${app.baseURL}/api/v1/health`, { headers: { origin: ALLOWED } });
        assert.equal(simple.headers.get("access-control-allow-credentials"), null);
        assert.equal(simple.headers.get("access-control-allow-origin"), ALLOWED);
        assert.equal((await preflight(app.baseURL, ALLOWED)).headers.get("access-control-allow-credentials"), null);
    } finally {
        await app.close();
    }
});

void test("R15: con CORS_ALLOW_CREDENTIALS solo el origen exacto recibe credenciales y nunca un comodin", async () => {
    const app = await startRefreshApp({ allowCredentials: true });
    try {
        const allowed = await fetch(`${app.baseURL}/api/v1/auth/refresh-token`, {
            method: "POST",
            headers: { origin: ALLOWED },
        });
        assert.equal(allowed.headers.get("access-control-allow-credentials"), "true");
        assert.equal(allowed.headers.get("access-control-allow-origin"), ALLOWED);
        assert.equal((await preflight(app.baseURL, ALLOWED)).headers.get("access-control-allow-credentials"), "true");

        const foreign = await fetch(`${app.baseURL}/api/v1/auth/refresh-token`, {
            method: "POST",
            headers: { origin: "https://evil.example" },
        });
        assert.equal(foreign.headers.get("access-control-allow-credentials"), null);
        assert.equal(foreign.headers.get("access-control-allow-origin"), null);

        const noOrigin = await fetch(`${app.baseURL}/api/v1/health`);
        assert.equal(noOrigin.headers.get("access-control-allow-credentials"), null);
        assert.notEqual(allowed.headers.get("access-control-allow-origin"), "*");
    } finally {
        await app.close();
    }
});
