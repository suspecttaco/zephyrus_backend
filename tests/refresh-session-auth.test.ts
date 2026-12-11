import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { readJson } from "./helpers.js";
import { EMAIL, startRefreshApp } from "./support/refresh-http.js";

void test("R13: los tres roles renuevan su propia sesion y el rol vigente viaja en la respuesta", async () => {
    for (const role of Object.values(UserRole)) {
        const app = await startRefreshApp();
        try {
            const { body } = await app.signUp();
            const user = await app.repos.userRepository.findByEmail(EMAIL);
            assert.ok(user);
            await app.repos.userRepository.save(user.withRole(role));
            const response = await app.refresh({ refreshToken: body.refreshToken });
            assert.equal(response.status, 200, role);
            assert.equal(((await readJson(response)).user as { role: string }).role, role);
        } finally {
            await app.close();
        }
    }
});

void test("R13: renovar y revocar no exigen Authorization, y el resto de /auth sigue denegado por defecto", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        assert.equal((await app.refresh({ refreshToken: body.refreshToken })).status, 200);
        assert.equal((await app.revoke({ refreshToken: body.refreshToken })).status, 204);
        for (const path of ["/api/v1/auth/refresh", "/api/v1/auth/refresh-token/otro", "/api/v1/auth/sesiones"]) {
            const response = await fetch(`${app.baseURL}${path}`, { method: "POST" });
            assert.equal(response.status, 401, path);
            assert.equal(response.headers.get("www-authenticate"), "Bearer", path);
        }
    } finally {
        await app.close();
    }
});

void test("R13: el token de un usuario solo opera sobre su familia: renovar con el de Ana devuelve a Ana", async () => {
    const app = await startRefreshApp();
    try {
        const ana = await app.signUp();
        const luis = await app.signUp({ email: "luis@example.com", name: "Luis" });
        const renewed = await readJson(await app.refresh({ refreshToken: ana.body.refreshToken }));
        assert.equal((renewed.user as { email: string }).email, EMAIL);
        const luisRenewed = await readJson(await app.refresh({ refreshToken: luis.body.refreshToken }));
        assert.equal((luisRenewed.user as { email: string }).email, "luis@example.com");
    } finally {
        await app.close();
    }
});

void test("R13: el orden es 400 de forma, luego 429 y despues 401 o 409", async () => {
    const app = await startRefreshApp({ rateLimit: { maxAttempts: 1, windowSeconds: 900 } });
    try {
        const { body } = await app.signUp();
        await app.refresh({ refreshToken: body.refreshToken });
        assert.equal((await app.refresh({ refreshToken: body.refreshToken })).status, 409);
        assert.equal((await app.refresh({ refreshToken: "x".repeat(43) })).status, 401);
        assert.equal((await app.refresh({ refreshToken: "x".repeat(43) })).status, 429);
        assert.equal((await app.refresh({ refreshToken: body.refreshToken })).status, 429);
        assert.equal((await app.refresh({ refreshToken: "corto" })).status, 400);
        assert.equal((await app.refresh()).status, 400);
    } finally {
        await app.close();
    }
});
