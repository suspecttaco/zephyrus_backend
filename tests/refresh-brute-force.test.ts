import { test } from "node:test";
import assert from "node:assert/strict";
import { readJson } from "./helpers.js";
import { startRefreshApp } from "./support/refresh-http.js";

const invented = (index: number): string => String(index).padStart(43, "k");

void test("R8: 30 tokens inventados dan 401 y el siguiente 429 con Retry-After, incluso con un token valido", async () => {
    const app = await startRefreshApp({ rateLimit: { maxAttempts: 30, windowSeconds: 900 } });
    try {
        const { body } = await app.signUp();
        for (let index = 0; index < 30; index += 1) {
            assert.equal((await app.refresh({ refreshToken: invented(index) })).status, 401, String(index));
        }
        const blocked = await app.refresh({ refreshToken: invented(31) });
        assert.equal(blocked.status, 429);
        assert.equal(blocked.headers.get("retry-after"), "900");
        const valid = await app.refresh({ refreshToken: body.refreshToken });
        assert.equal(valid.status, 429);
        assert.ok(Number(valid.headers.get("retry-after")) > 0);
    } finally {
        await app.close();
    }
});

void test("R8: la ventana vence con el reloj inyectado y despues un token valido renueva", async () => {
    const app = await startRefreshApp({ rateLimit: { maxAttempts: 3, windowSeconds: 60 } });
    try {
        const { body } = await app.signUp();
        for (let index = 0; index < 3; index += 1) await app.refresh({ refreshToken: invented(index) });
        assert.equal((await app.refresh({ refreshToken: body.refreshToken })).status, 429);
        app.clock.advance(30);
        const mid = await app.refresh({ refreshToken: body.refreshToken });
        assert.equal(mid.status, 429);
        assert.equal(mid.headers.get("retry-after"), "30");
        app.clock.advance(31);
        assert.equal((await app.refresh({ refreshToken: body.refreshToken })).status, 200);
    } finally {
        await app.close();
    }
});

void test("R8: una renovacion correcta no reinicia el contador y los 400 de forma no cuentan", async () => {
    const app = await startRefreshApp({ rateLimit: { maxAttempts: 3, windowSeconds: 900 } });
    try {
        const { body } = await app.signUp();
        await app.refresh({ refreshToken: invented(1) });
        await app.refresh({ refreshToken: invented(2) });
        for (let index = 0; index < 5; index += 1)
            assert.equal((await app.refresh({ refreshToken: "corto" })).status, 400);
        const ok = await app.refresh({ refreshToken: body.refreshToken });
        assert.equal(ok.status, 200);
        assert.equal((await app.refresh({ refreshToken: invented(3) })).status, 401);
        const renewed = await readJson(ok);
        assert.equal((await app.refresh({ refreshToken: renewed.refreshToken })).status, 429);
    } finally {
        await app.close();
    }
});

void test("R8: el limite de refresh y el del login no se mezclan en ningun sentido", async () => {
    const app = await startRefreshApp({ rateLimit: { maxAttempts: 2, windowSeconds: 900 } });
    try {
        const { body } = await app.signUp();
        for (let index = 0; index < 4; index += 1) {
            assert.equal((await app.signIn({ password: "Incorrecta1" })).response.status, 401);
        }
        assert.equal((await app.refresh({ refreshToken: body.refreshToken })).status, 200);
        assert.equal((await app.refresh({ refreshToken: invented(1) })).status, 401);
        assert.equal((await app.refresh({ refreshToken: invented(2) })).status, 401);
        assert.equal((await app.refresh({ refreshToken: invented(3) })).status, 429);
        assert.equal((await app.signIn()).response.status, 200);
    } finally {
        await app.close();
    }
});
