import { test } from "node:test";
import assert from "node:assert/strict";
import { cookieOf, cookieValue, startRefreshApp, withCookie } from "./support/refresh-http.js";

const CLEARED = "zx_refresh=; HttpOnly; SameSite=Strict; Path=/api/v1/auth; Max-Age=0";

void test("R7: el logout con refreshToken en el cuerpo revoca la familia y el access presentado", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        const response = await app.logoutWith(body.accessToken as string, { refreshToken: body.refreshToken });
        assert.equal(response.status, 204);
        assert.deepEqual(cookieOf(response), [CLEARED]);
        assert.equal((await app.me(body.accessToken as string)).status, 401);
        assert.equal((await app.refresh({ refreshToken: body.refreshToken })).status, 401);
    } finally {
        await app.close();
    }
});

void test("R7: el logout con la cookie revoca la familia y borra la cookie", async () => {
    const app = await startRefreshApp();
    try {
        const { response, body } = await app.signUp({ refreshTransport: "cookie" });
        const token = cookieValue(response) ?? "";
        const out = await app.logoutWith(body.accessToken as string, undefined, withCookie(token));
        assert.equal(out.status, 204);
        assert.deepEqual(cookieOf(out), [CLEARED]);
        assert.equal((await app.refresh(undefined, withCookie(token))).status, 401);
    } finally {
        await app.close();
    }
});

void test("R7: el logout con el access ya vencido tras renovar revoca igual el ultimo access de la familia", async () => {
    const app = await startRefreshApp();
    try {
        const { body: first } = await app.signUp();
        app.clock.advance(600);
        const second = (await (await app.refresh({ refreshToken: first.refreshToken })).json()) as {
            accessToken: string;
            refreshToken: string;
        };
        assert.equal(
            (await app.logoutWith(first.accessToken as string, { refreshToken: second.refreshToken })).status,
            204,
        );
        assert.equal((await app.me(second.accessToken)).status, 401);
        assert.equal((await app.refresh({ refreshToken: second.refreshToken })).status, 401);
    } finally {
        await app.close();
    }
});

void test("R7: el logout con un refresh token ajeno, inexistente o ya revocado da 204 y no toca la familia ajena", async () => {
    const app = await startRefreshApp();
    try {
        const ana = await app.signUp();
        const luis = await app.signUp({ email: "luis@example.com", name: "Luis" });
        for (const refreshToken of [luis.body.refreshToken, "n".repeat(43)]) {
            const response = await app.logoutWith(ana.body.accessToken as string, { refreshToken });
            assert.equal(response.status, 204);
        }
        assert.equal((await app.me(ana.body.accessToken as string)).status, 401);
        assert.equal((await app.refresh({ refreshToken: luis.body.refreshToken })).status, 200);
        assert.equal((await app.refresh({ refreshToken: ana.body.refreshToken })).status, 200);
        const again = await app.logoutWith(ana.body.accessToken as string, { refreshToken: ana.body.refreshToken });
        assert.equal(again.status, 204);
    } finally {
        await app.close();
    }
});

void test("R7: el logout sin refresh token conserva el comportamiento previo (solo el jti, sin Set-Cookie) y no cierra la familia", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        const response = await app.logoutWith(body.accessToken as string);
        assert.equal(response.status, 204);
        assert.deepEqual(cookieOf(response), []);
        assert.equal((await app.me(body.accessToken as string)).status, 401);
        assert.equal((await app.refresh({ refreshToken: body.refreshToken })).status, 200);
    } finally {
        await app.close();
    }
});

void test("R7: el logout con cookie y cuerpo a la vez o con un token de forma invalida en el cuerpo da 400 sin revocar", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        const token = body.refreshToken as string;
        const both = await app.logoutWith(body.accessToken as string, { refreshToken: token }, withCookie(token));
        assert.equal(both.status, 400);
        const malformed = await app.logoutWith(body.accessToken as string, { refreshToken: "corto" });
        assert.equal(malformed.status, 400);
        assert.equal((await app.me(body.accessToken as string)).status, 200);
        assert.equal((await app.refresh({ refreshToken: token })).status, 200);
    } finally {
        await app.close();
    }
});

void test("R7: el logout ignora en silencio una cookie corrupta y la borra", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        const response = await app.logoutWith(body.accessToken as string, undefined, withCookie("corrupta"));
        assert.equal(response.status, 204);
        assert.deepEqual(cookieOf(response), [CLEARED]);
    } finally {
        await app.close();
    }
});

void test("R7: revoke es publico, revoca la familia y el ultimo access aunque el access ya haya expirado, y borra la cookie", async () => {
    const app = await startRefreshApp();
    try {
        const { response, body } = await app.signUp({ refreshTransport: "cookie" });
        const token = cookieValue(response) ?? "";
        app.clock.advance(3600);
        assert.equal((await app.me(body.accessToken as string)).status, 401);
        const revoked = await app.revoke(undefined, withCookie(token));
        assert.equal(revoked.status, 204);
        assert.equal(await revoked.text(), "");
        assert.deepEqual(cookieOf(revoked), [CLEARED]);
        assert.equal((await app.refresh(undefined, withCookie(token))).status, 401);
    } finally {
        await app.close();
    }
});

void test("R7: revoke con el cuerpo mata el ultimo access vivo y es idempotente para tokens validos, inexistentes y ya revocados", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        assert.equal((await app.me(body.accessToken as string)).status, 200);
        for (const refreshToken of [body.refreshToken, body.refreshToken, "m".repeat(43)]) {
            const response = await app.revoke({ refreshToken });
            assert.equal(response.status, 204);
            assert.deepEqual(cookieOf(response), [CLEARED]);
        }
        assert.equal((await app.me(body.accessToken as string)).status, 401);
    } finally {
        await app.close();
    }
});

void test("R7: revoke solo afecta a la familia presentada y no a las otras sesiones del usuario", async () => {
    const app = await startRefreshApp();
    try {
        const phone = await app.signUp();
        const laptop = await app.signIn();
        assert.equal((await app.revoke({ refreshToken: phone.body.refreshToken })).status, 204);
        assert.equal((await app.refresh({ refreshToken: laptop.body.refreshToken })).status, 200);
        assert.equal((await app.me(laptop.body.accessToken as string)).status, 200);
    } finally {
        await app.close();
    }
});

void test("R7: revoke da 400 con cookie y cuerpo a la vez o cuerpo mal formado, 204 sin token y 405 con otros metodos", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        const token = body.refreshToken as string;
        assert.equal((await app.revoke({ refreshToken: token }, withCookie(token))).status, 400);
        assert.equal((await app.revoke({ refreshToken: 7 })).status, 400);
        assert.equal((await app.revoke({ refreshToken: token, otro: 1 })).status, 400);
        assert.equal((await app.revoke()).status, 204);
        assert.equal((await app.revoke({})).status, 204);
        assert.equal((await app.refresh({ refreshToken: token })).status, 200);
        for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
            const response = await fetch(`${app.baseURL}/api/v1/auth/refresh-token/revoke`, { method });
            assert.equal(response.status, 405, method);
            assert.equal(response.headers.get("allow"), "POST", method);
        }
    } finally {
        await app.close();
    }
});
