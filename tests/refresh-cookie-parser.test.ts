import { test } from "node:test";
import assert from "node:assert/strict";
import {
    REFRESH_COOKIE_NAME,
    clearRefreshCookie,
    readRefreshCookie,
    setRefreshCookie,
} from "../src/presentation/refresh-cookie.js";

const TOKEN = "Abc_-0123456789Abc_-0123456789Abc_-01234567";

function request(...cookie: string[]) {
    return { headersDistinct: cookie.length > 0 ? { cookie } : {} };
}

function fakeResponse() {
    const headers: [string, string][] = [];
    return {
        headers,
        append(name: string, value: string) {
            headers.push([name, value]);
            return this;
        },
    };
}

void test("R3: sin cabecera Cookie la cookie esta ausente", () => {
    assert.deepEqual(readRefreshCookie(request()), { kind: "absent" });
    assert.deepEqual(readRefreshCookie(request("theme=dark; lang=es")), { kind: "absent" });
});

void test("R3: lee zx_refresh entre otras cookies y con espacios", () => {
    assert.deepEqual(readRefreshCookie(request(`a=1; ${REFRESH_COOKIE_NAME}=${TOKEN}; b=2`)), {
        kind: "valid",
        token: TOKEN,
    });
    assert.deepEqual(readRefreshCookie(request(`${REFRESH_COOKIE_NAME}=${TOKEN}`)), { kind: "valid", token: TOKEN });
});

void test("R3: un duplicado del nombre, en una o dos cabeceras, es invalido", () => {
    assert.deepEqual(readRefreshCookie(request(`zx_refresh=${TOKEN}; zx_refresh=${TOKEN}`)), { kind: "invalid" });
    assert.deepEqual(readRefreshCookie(request(`zx_refresh=${TOKEN}`, `zx_refresh=${TOKEN}`)), { kind: "invalid" });
});

void test("R3: una forma invalida (corta, larga, comillas, caracteres fuera de base64url, vacia) es invalida", () => {
    for (const value of ["", "short", `${TOKEN}x`, `"${TOKEN}"`, `${TOKEN.slice(0, 42)}+`, `${TOKEN.slice(0, 42)}%`]) {
        assert.deepEqual(readRefreshCookie(request(`zx_refresh=${value}`)), { kind: "invalid" }, value);
    }
});

void test("R3: el nombre es exacto: una cookie con prefijo o sufijo parecido se ignora", () => {
    assert.deepEqual(readRefreshCookie(request(`xzx_refresh=${TOKEN}; zx_refresh2=${TOKEN}; ZX_REFRESH=${TOKEN}`)), {
        kind: "absent",
    });
});

void test("R3: setRefreshCookie emite HttpOnly, SameSite=Strict, Path de /auth y Max-Age exacto", () => {
    const res = fakeResponse();
    setRefreshCookie(res as never, TOKEN, 604800, false);
    assert.deepEqual(res.headers, [
        ["Set-Cookie", `zx_refresh=${TOKEN}; HttpOnly; SameSite=Strict; Path=/api/v1/auth; Max-Age=604800`],
    ]);
});

void test("R3: Secure se anade solo si se pide y clearRefreshCookie usa Max-Age=0 con los mismos atributos", () => {
    const secure = fakeResponse();
    setRefreshCookie(secure as never, TOKEN, 60, true);
    assert.match(secure.headers[0][1], /; Secure$/);
    const cleared = fakeResponse();
    clearRefreshCookie(cleared as never, true);
    clearRefreshCookie(cleared as never, false);
    assert.deepEqual(cleared.headers, [
        ["Set-Cookie", "zx_refresh=; HttpOnly; SameSite=Strict; Path=/api/v1/auth; Max-Age=0; Secure"],
        ["Set-Cookie", "zx_refresh=; HttpOnly; SameSite=Strict; Path=/api/v1/auth; Max-Age=0"],
    ]);
});
