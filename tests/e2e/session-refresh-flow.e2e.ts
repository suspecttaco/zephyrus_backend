import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";

const API = "/api/v1";
const REFRESH = `${API}/auth/refresh-token`;
const GRACE_SECONDS = 1;

let server: RealServer;

const run = randomUUID().slice(0, 8);
const state: { access?: string; refresh?: string; previous?: string; email?: string } = {};

const known = (value: string | undefined, label: string): string => {
    assert.ok(value, `${label} must exist`);
    return value;
};

before(async () => {
    await prepareDatabase();
    server = await startRealServer({ REFRESH_REUSE_GRACE_SECONDS: String(GRACE_SECONDS) });
});

after(async () => {
    await server.stop();
    await dropQueueKeys(server.queuePrefix);
});

const call = (
    token: string | undefined,
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
) => contracted(server.base, method, path, token, body, headers);

void test("E2E sesion renovable paso 1: registro entrega access y refresh token y el access abre una ruta protegida", async () => {
    state.email = `ana-${run}@example.test`;
    const created = await call(undefined, "POST", `${API}/auth/register`, {
        email: state.email,
        password: PASSWORD,
        name: "Ana",
    });
    assert.equal(created.status, 201);
    assert.match(String(created.body.refreshToken), /^[A-Za-z0-9_-]{43}$/);
    assert.equal(created.body.refreshExpiresIn, 7 * 86_400);
    state.access = String(created.body.accessToken);
    state.refresh = String(created.body.refreshToken);
    assert.equal((await call(state.access, "GET", `${API}/auth/me`)).status, 200);
});

void test("E2E sesion renovable paso 2: renovar rota el refresh token y el nuevo access sirve", async () => {
    const renewed = await call(undefined, "POST", REFRESH, { refreshToken: known(state.refresh, "refresh") });
    assert.equal(renewed.status, 200);
    assert.notEqual(renewed.body.refreshToken, state.refresh);
    state.previous = state.refresh;
    state.refresh = String(renewed.body.refreshToken);
    state.access = String(renewed.body.accessToken);
    assert.equal((await call(state.access, "GET", `${API}/auth/me`)).status, 200);
});

void test("E2E sesion renovable paso 3: dos renovaciones simultaneas reales con el mismo token dan un 200 y un 409", async () => {
    const token = known(state.refresh, "refresh");
    const replies = await Promise.all([
        call(undefined, "POST", REFRESH, { refreshToken: token }),
        call(undefined, "POST", REFRESH, { refreshToken: token }),
    ]);
    assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409]);
    const winner = replies.find((reply) => reply.status === 200);
    assert.ok(winner);
    state.previous = token;
    state.refresh = String(winner.body.refreshToken);
    state.access = String(winner.body.accessToken);
});

void test("E2E sesion renovable paso 4: el token consumido tras la gracia es robo, revoca la familia y el access ya no sirve", async () => {
    await new Promise((resolve) => setTimeout(resolve, GRACE_SECONDS * 1000 + 300));
    const stolen = await call(undefined, "POST", REFRESH, { refreshToken: known(state.previous, "previous") });
    assert.equal(stolen.status, 401);
    const current = await call(undefined, "POST", REFRESH, { refreshToken: known(state.refresh, "refresh") });
    assert.equal(current.status, 401);
    assert.equal((await call(known(state.access, "access"), "GET", `${API}/auth/me`)).status, 401);
});

void test("E2E sesion renovable paso 5: login con cookie, renovacion por cookie y logout cierran la familia", async () => {
    const login = await fetch(`${server.base}${API}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: state.email, password: PASSWORD, refreshTransport: "cookie" }),
    });
    assert.equal(login.status, 200);
    const body = (await login.json()) as { accessToken: string; refreshToken?: string };
    assert.equal(body.refreshToken, undefined);
    const cookie = login.headers.getSetCookie().find((line) => line.startsWith("zx_refresh="));
    assert.ok(cookie);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\/api\/v1\/auth/);
    const pair = cookie.slice(0, cookie.indexOf(";"));

    const renewed = await call(undefined, "POST", REFRESH, {}, { cookie: pair });
    assert.equal(renewed.status, 200);
    const rotated = renewed.headers.getSetCookie().find((line) => line.startsWith("zx_refresh="));
    assert.ok(rotated);
    assert.notEqual(rotated.slice(0, rotated.indexOf(";")), pair);

    const logout = await call(
        String(renewed.body.accessToken),
        "POST",
        `${API}/auth/logout`,
        {},
        {
            cookie: rotated.slice(0, rotated.indexOf(";")),
        },
    );
    assert.equal(logout.status, 204);
    const after = await call(undefined, "POST", REFRESH, {}, { cookie: rotated.slice(0, rotated.indexOf(";")) });
    assert.equal(after.status, 401);
});

void test("E2E sesion renovable paso 6: revocar sin access token es idempotente y deja el refresh sin efecto", async () => {
    const login = await call(undefined, "POST", `${API}/auth/login`, { email: state.email, password: PASSWORD });
    const token = String(login.body.refreshToken);
    assert.equal((await call(undefined, "POST", `${REFRESH}/revoke`, { refreshToken: token })).status, 204);
    assert.equal((await call(undefined, "POST", `${REFRESH}/revoke`, { refreshToken: token })).status, 204);
    assert.equal((await call(undefined, "POST", REFRESH, { refreshToken: token })).status, 401);
});
