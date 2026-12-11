import { test } from "node:test";
import assert from "node:assert/strict";
import { cookieOf, cookieValue, startRefreshApp, withCookie } from "./support/refresh-http.js";

const CLEARED = "zx_refresh=; HttpOnly; SameSite=Strict; Path=/api/v1/auth; Max-Age=0";
const UNKNOWN = "u".repeat(43);

void test("R3: la cookie de login lleva HttpOnly, SameSite=Strict, Path=/api/v1/auth y Max-Age igual a refreshExpiresIn, sin Secure en desarrollo", async () => {
    const app = await startRefreshApp();
    try {
        const { response, body } = await app.signUp({ refreshTransport: "cookie" });
        const [cookie] = cookieOf(response);
        assert.equal(
            cookie,
            `zx_refresh=${cookieValue(response) ?? "?"}; HttpOnly; SameSite=Strict; Path=/api/v1/auth; Max-Age=${String(body.refreshExpiresIn)}`,
        );
        assert.ok(!cookie.includes("Secure"));
        assert.ok(!cookie.includes("Domain"));
    } finally {
        await app.close();
    }
});

void test("R3: con REFRESH_COOKIE_SECURE verdadero la cookie emitida y la borrada llevan Secure", async () => {
    const app = await startRefreshApp({ cookieSecure: true });
    try {
        const { response } = await app.signUp({ refreshTransport: "cookie" });
        assert.match(cookieOf(response)[0], /; Secure$/);
        const denied = await app.refresh(undefined, withCookie(UNKNOWN));
        assert.equal(denied.status, 401);
        assert.equal(cookieOf(denied)[0], `${CLEARED}; Secure`);
    } finally {
        await app.close();
    }
});

void test("R3: un 401 a una peticion con cookie la borra con los mismos atributos y un 401 con cuerpo no emite cookie", async () => {
    const app = await startRefreshApp();
    try {
        const withCookieResponse = await app.refresh(undefined, withCookie(UNKNOWN));
        assert.equal(withCookieResponse.status, 401);
        assert.deepEqual(cookieOf(withCookieResponse), [CLEARED]);
        const withBody = await app.refresh({ refreshToken: UNKNOWN });
        assert.equal(withBody.status, 401);
        assert.deepEqual(cookieOf(withBody), []);
    } finally {
        await app.close();
    }
});

void test("R3: un 409 por carrera conserva la cookie y la renovacion correcta la reemite", async () => {
    const app = await startRefreshApp();
    try {
        const { response } = await app.signUp({ refreshTransport: "cookie" });
        const original = cookieValue(response) ?? "";
        const first = await app.refresh(undefined, withCookie(original));
        assert.equal(first.status, 200);
        app.clock.advance(2);
        const second = await app.refresh(undefined, withCookie(original));
        assert.equal(second.status, 409);
        assert.deepEqual(cookieOf(second), []);
        assert.equal(cookieOf(first).length, 1);
    } finally {
        await app.close();
    }
});

void test("R3: una cookie duplicada o con forma invalida da 400 sin borrar nada y sin tocar la familia", async () => {
    const app = await startRefreshApp();
    try {
        const { response } = await app.signUp({ refreshTransport: "cookie" });
        const token = cookieValue(response) ?? "";
        const duplicated = await app.refresh(undefined, { cookie: `zx_refresh=${token}; zx_refresh=${token}` });
        assert.equal(duplicated.status, 400);
        assert.deepEqual(cookieOf(duplicated), []);
        const malformed = await app.refresh(undefined, withCookie(`${token}!`));
        assert.equal(malformed.status, 400);
        assert.equal((await app.refresh(undefined, withCookie(token))).status, 200);
    } finally {
        await app.close();
    }
});

void test("R3: otras cookies del navegador conviven con zx_refresh", async () => {
    const app = await startRefreshApp();
    try {
        const { response } = await app.signUp({ refreshTransport: "cookie" });
        const token = cookieValue(response) ?? "";
        const renewed = await app.refresh(undefined, { cookie: `theme=dark; zx_refresh=${token}; lang=es` });
        assert.equal(renewed.status, 200);
    } finally {
        await app.close();
    }
});
