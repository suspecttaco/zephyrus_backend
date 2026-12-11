import { test } from "node:test";
import assert from "node:assert/strict";
import { readJson } from "./helpers.js";
import { cookieValue, startRefreshApp, withCookie } from "./support/refresh-http.js";
import type { RefreshApp } from "./support/refresh-http.js";

const REFRESH = "/api/v1/auth/refresh-token";
const REVOKE = "/api/v1/auth/refresh-token/revoke";
const LOGOUT = "/api/v1/auth/logout";

const NON_JSON = [
    { "content-type": "text/plain" },
    { "content-type": "application/x-www-form-urlencoded" },
    { "content-type": "multipart/form-data; boundary=x" },
    {},
] as const;

async function cookieSession(app: RefreshApp) {
    const { response, body } = await app.signUp({ refreshTransport: "cookie" });
    return { cookie: cookieValue(response) ?? "", access: String(body.accessToken) };
}

function rawPost(app: RefreshApp, path: string, headers: Record<string, string>, body?: string): Promise<Response> {
    return fetch(`${app.baseURL}${path}`, { method: "POST", headers, body });
}

void test("R3: renovar con la cookie y un cuerpo que no es JSON da 415 sin rotar ni emitir cookie", async () => {
    const app = await startRefreshApp();
    try {
        const { cookie } = await cookieSession(app);
        for (const type of NON_JSON) {
            const response = await rawPost(app, REFRESH, { ...type, ...withCookie(cookie) }, "x=1");
            assert.equal(response.status, 415, JSON.stringify(type));
            assert.deepEqual(response.headers.getSetCookie(), []);
            assert.equal((await readJson(response)).error !== undefined, true);
        }
        const ok = await app.refresh({}, withCookie(cookie));
        assert.equal(ok.status, 200);
        assert.ok(cookieValue(ok));
    } finally {
        await app.close();
    }
});

void test("R3: renovar con la cookie y JSON (incluido charset) da 200", async () => {
    const app = await startRefreshApp();
    try {
        const { cookie } = await cookieSession(app);
        const response = await rawPost(
            app,
            REFRESH,
            { "content-type": "application/json; charset=utf-8", ...withCookie(cookie) },
            "{}",
        );
        assert.equal(response.status, 200);
    } finally {
        await app.close();
    }
});

void test("R3: sin cookie ni token, un cuerpo no JSON da 415 y sin tipo de contenido sigue siendo 400 por falta de token", async () => {
    const app = await startRefreshApp();
    try {
        const text = await rawPost(app, REFRESH, { "content-type": "text/plain" }, "x");
        assert.equal(text.status, 415);
        const none = await rawPost(app, REFRESH, {});
        assert.equal(none.status, 400);
        const json = await app.refresh({});
        assert.equal(json.status, 400);
    } finally {
        await app.close();
    }
});

void test("R7: revocar con la cookie y un cuerpo que no es JSON da 415 sin revocar la familia", async () => {
    const app = await startRefreshApp();
    try {
        const { cookie } = await cookieSession(app);
        for (const type of NON_JSON) {
            const response = await rawPost(app, REVOKE, { ...type, ...withCookie(cookie) }, "x=1");
            assert.equal(response.status, 415, JSON.stringify(type));
            assert.deepEqual(response.headers.getSetCookie(), []);
        }
        assert.equal((await app.refresh({}, withCookie(cookie))).status, 200);
    } finally {
        await app.close();
    }
});

void test("R7: revocar con la cookie y JSON da 204, y sin cookie ni tipo de contenido sigue dando 204", async () => {
    const app = await startRefreshApp();
    try {
        const { cookie } = await cookieSession(app);
        assert.equal((await app.revoke({}, withCookie(cookie))).status, 204);
        assert.equal((await app.refresh({}, withCookie(cookie))).status, 401);
        assert.equal((await rawPost(app, REVOKE, {})).status, 204);
        assert.equal((await rawPost(app, REVOKE, { "content-type": "text/plain" }, "x")).status, 415);
    } finally {
        await app.close();
    }
});

void test("R7: el logout con la cookie y un cuerpo que no es JSON da 415 sin revocar el access ni la familia", async () => {
    const app = await startRefreshApp();
    try {
        const { cookie, access } = await cookieSession(app);
        for (const type of NON_JSON) {
            const response = await rawPost(
                app,
                LOGOUT,
                { ...type, authorization: `Bearer ${access}`, ...withCookie(cookie) },
                "x=1",
            );
            assert.equal(response.status, 415, JSON.stringify(type));
        }
        assert.equal((await app.me(access)).status, 200);
        const closed = await app.logoutWith(access, {}, withCookie(cookie));
        assert.equal(closed.status, 204);
        assert.equal((await app.refresh({}, withCookie(cookie))).status, 401);
    } finally {
        await app.close();
    }
});

void test("R7: el logout sin cookie ni token acepta cuerpo ausente sin tipo de contenido y rechaza un tipo no JSON", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        const access = String(body.accessToken);
        const text = await rawPost(
            app,
            LOGOUT,
            { authorization: `Bearer ${access}`, "content-type": "text/plain" },
            "x",
        );
        assert.equal(text.status, 415);
        assert.equal((await rawPost(app, LOGOUT, { authorization: `Bearer ${access}` })).status, 204);
    } finally {
        await app.close();
    }
});
