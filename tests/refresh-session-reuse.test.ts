import { test } from "node:test";
import assert from "node:assert/strict";
import { readJson } from "./helpers.js";
import { cookieOf, startRefreshApp, withCookie, cookieValue } from "./support/refresh-http.js";

void test("R5: reusar un token consumido fuera de la gracia mata la familia y el ultimo access token", async () => {
    const app = await startRefreshApp();
    try {
        const { body: first } = await app.signUp();
        app.clock.advance(3300);
        const second = await readJson(await app.refresh({ refreshToken: first.refreshToken }));
        assert.equal((await app.me(second.accessToken as string)).status, 200);
        app.clock.advance(60);

        const reuse = await app.refresh({ refreshToken: first.refreshToken });
        assert.equal(reuse.status, 401);

        assert.equal((await app.me(second.accessToken as string)).status, 401);
        assert.equal((await app.refresh({ refreshToken: second.refreshToken })).status, 401);
    } finally {
        await app.close();
    }
});

void test("R5: el 401 es identico para token inexistente, revocado, vencido y reuso", async () => {
    const app = await startRefreshApp();
    try {
        const { body: first } = await app.signUp();
        const unknown = await app.refresh({ refreshToken: "q".repeat(43) });
        const second = await readJson(await app.refresh({ refreshToken: first.refreshToken }));
        app.clock.advance(60);
        const reuse = await app.refresh({ refreshToken: first.refreshToken });
        const revoked = await app.refresh({ refreshToken: second.refreshToken });
        const other = await app.signIn();
        app.clock.advance(8 * 86_400);
        const expired = await app.refresh({ refreshToken: other.body.refreshToken });
        const bodies = await Promise.all([unknown, reuse, revoked, expired].map((response) => response.text()));
        for (const response of [unknown, reuse, revoked, expired]) {
            assert.equal(response.status, 401);
            assert.equal(response.headers.get("www-authenticate"), "Bearer");
        }
        assert.equal(new Set(bodies).size, 1);
    } finally {
        await app.close();
    }
});

void test("R5: el reuso solo mata la familia afectada, no las otras sesiones del usuario", async () => {
    const app = await startRefreshApp();
    try {
        const { body: phone } = await app.signUp();
        const laptop = await app.signIn();
        await app.refresh({ refreshToken: phone.refreshToken });
        app.clock.advance(60);
        assert.equal((await app.refresh({ refreshToken: phone.refreshToken })).status, 401);
        assert.equal((await app.refresh({ refreshToken: laptop.body.refreshToken })).status, 200);
        assert.equal((await app.me(laptop.body.accessToken as string)).status, 200);
    } finally {
        await app.close();
    }
});

void test("R5: la revocacion por reuso persiste aunque la respuesta sea un error (la segunda vez sigue siendo 401)", async () => {
    const app = await startRefreshApp();
    try {
        const { body: first } = await app.signUp();
        const second = await readJson(await app.refresh({ refreshToken: first.refreshToken }));
        app.clock.advance(60);
        await app.refresh({ refreshToken: first.refreshToken });
        const user = await app.repos.userRepository.findByEmail("ana@example.com");
        assert.ok(user);
        assert.equal((await app.repos.refreshSessionRepository.activeFamilies(user.id, app.clock.now())).length, 0);
        app.clock.advance(1);
        assert.equal((await app.refresh({ refreshToken: second.refreshToken })).status, 401);
    } finally {
        await app.close();
    }
});

void test("R5: con cookie, el reuso borra la cookie y la cookie rotada deja de servir", async () => {
    const app = await startRefreshApp();
    try {
        const { response } = await app.signUp({ refreshTransport: "cookie" });
        const original = cookieValue(response) ?? "";
        const rotated = cookieValue(await app.refresh(undefined, withCookie(original))) ?? "";
        app.clock.advance(60);
        const reuse = await app.refresh(undefined, withCookie(original));
        assert.equal(reuse.status, 401);
        assert.match(cookieOf(reuse)[0], /Max-Age=0$/);
        assert.equal((await app.refresh(undefined, withCookie(rotated))).status, 401);
    } finally {
        await app.close();
    }
});

void test("R5: un token de otro usuario nunca revoca la familia ajena: cada familia solo se afecta con su propio token", async () => {
    const app = await startRefreshApp();
    try {
        const ana = await app.signUp();
        const luis = await app.signUp({ email: "luis@example.com", name: "Luis" });
        app.clock.advance(60);
        assert.equal((await app.refresh({ refreshToken: "z".repeat(43) })).status, 401);
        assert.equal((await app.refresh({ refreshToken: ana.body.refreshToken })).status, 200);
        assert.equal((await app.refresh({ refreshToken: luis.body.refreshToken })).status, 200);
    } finally {
        await app.close();
    }
});
