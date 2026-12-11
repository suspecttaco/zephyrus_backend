import { test } from "node:test";
import assert from "node:assert/strict";
import { readJson } from "./helpers.js";
import { cookieOf, cookieValue, startRefreshApp, withCookie } from "./support/refresh-http.js";

void test("R19: el caso real de la sesion renovable sobre el servidor en memoria con reloj inyectado", async () => {
    const app = await startRefreshApp();
    try {
        const { body: opened } = await app.signUp();
        const first = opened.refreshToken as string;
        assert.equal(opened.refreshExpiresIn, 7 * 86_400);

        app.clock.advance(3600);
        const renewed = await readJson(await app.refresh({ refreshToken: first }));
        assert.equal(renewed.refreshExpiresIn, 7 * 86_400);
        const second = renewed.refreshToken as string;
        assert.notEqual(second, first);
        assert.equal((await app.me(renewed.accessToken as string)).status, 200);

        assert.equal((await app.refresh({ refreshToken: first })).status, 409);

        app.clock.advance(60);
        assert.equal((await app.refresh({ refreshToken: first })).status, 401);
        assert.equal((await app.refresh({ refreshToken: second })).status, 401);
        assert.equal((await app.me(renewed.accessToken as string)).status, 401);

        const again = await app.signIn({ refreshTransport: "cookie" });
        assert.equal(again.response.status, 200);
        assert.equal(again.body.refreshToken, undefined);
        const cookie = cookieValue(again.response);
        assert.ok(cookie);
        const viaCookie = await app.refresh(undefined, withCookie(cookie));
        assert.equal(viaCookie.status, 200);
        const rotated = cookieValue(viaCookie);
        assert.ok(rotated);
        assert.notEqual(rotated, cookie);
        const viaCookieBody = await readJson(viaCookie);
        assert.equal(viaCookieBody.refreshToken, undefined);

        const closed = await app.logoutWith(viaCookieBody.accessToken as string, {}, withCookie(rotated));
        assert.equal(closed.status, 204);
        assert.ok(cookieOf(closed).some((line) => line.startsWith("zx_refresh=;")));
        assert.equal((await app.refresh(undefined, withCookie(rotated))).status, 401);

        app.clock.advance(31 * 86_400);
        const late = await app.signIn();
        app.clock.advance(8 * 86_400);
        assert.equal((await app.refresh({ refreshToken: late.body.refreshToken })).status, 401);
    } finally {
        await app.close();
    }
});
