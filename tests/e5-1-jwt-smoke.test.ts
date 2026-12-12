import { test } from "node:test";
import assert from "node:assert/strict";
import { startAuthTestApp } from "./support/auth-app-support.js";
import { readJson } from "./helpers.js";

void test("el flujo registro, login, me, logout, me y logout se cumple", async () => {
    const app = await startAuthTestApp();
    try {
        const credentials = { email: "jwt-smoke@example.com", password: "Clave1234", name: "Ana" };
        assert.equal((await app.register(credentials)).status, 201);
        const login = await app.login({ email: credentials.email, password: credentials.password });
        assert.equal(login.status, 200);
        const token = (await readJson(login)).accessToken as string;
        assert.equal((await app.me(token)).status, 200);
        assert.equal((await app.logout(token)).status, 204);
        assert.equal((await app.me(token)).status, 401);
        assert.equal((await app.logout(token)).status, 204);
    } finally {
        await app.close();
    }
});
