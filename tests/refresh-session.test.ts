import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { readJson } from "./helpers.js";
import { EMAIL, cookieOf, cookieValue, startRefreshApp, withCookie } from "./support/refresh-http.js";

const PATTERN = /^[A-Za-z0-9_-]{43}$/;

void test("R2: renovar con el cuerpo devuelve AuthSession nueva y el token viejo deja de servir", async () => {
    const app = await startRefreshApp();
    try {
        const { body: first } = await app.signUp();
        app.clock.advance(3000);
        const response = await app.refresh({ refreshToken: first.refreshToken });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const second = await readJson(response);
        assert.deepEqual(Object.keys(second).sort(), [
            "accessToken",
            "expiresIn",
            "refreshExpiresIn",
            "refreshToken",
            "tokenType",
            "user",
        ]);
        assert.match(second.refreshToken as string, PATTERN);
        assert.notEqual(second.refreshToken, first.refreshToken);
        assert.notEqual(second.accessToken, first.accessToken);
        assert.deepEqual(second.user, first.user);
        assert.equal(second.refreshExpiresIn, 7 * 24 * 3600);

        app.clock.advance(30);
        const next = await app.refresh({ refreshToken: second.refreshToken });
        assert.equal(next.status, 200);
        const replay = await app.refresh({ refreshToken: first.refreshToken });
        assert.equal(replay.status, 401);
    } finally {
        await app.close();
    }
});

void test("R2: el access token nuevo abre /auth/me y el anterior sigue valido hasta su exp", async () => {
    const app = await startRefreshApp();
    try {
        const { body: first } = await app.signUp();
        app.clock.advance(600);
        const second = await readJson(await app.refresh({ refreshToken: first.refreshToken }));
        assert.equal((await app.me(second.accessToken as string)).status, 200);
        assert.equal((await app.me(first.accessToken as string)).status, 200);
        app.clock.advance(400);
        assert.equal((await app.me(first.accessToken as string)).status, 401);
        assert.equal((await app.me(second.accessToken as string)).status, 200);
    } finally {
        await app.close();
    }
});

void test("R2: un cambio de rol entre dos renovaciones se refleja sin nuevo login", async () => {
    const app = await startRefreshApp();
    try {
        const { body: first } = await app.signUp();
        const user = await app.repos.userRepository.findByEmail(EMAIL);
        assert.ok(user);
        assert.equal((first.user as { role: string }).role, UserRole.MEMBER);
        await app.repos.userRepository.save(user.withRole(UserRole.HOUSEHOLD_ADMIN));
        const second = await readJson(await app.refresh({ refreshToken: first.refreshToken }));
        assert.equal((second.user as { role: string }).role, UserRole.HOUSEHOLD_ADMIN);
    } finally {
        await app.close();
    }
});

void test("R2: un token de un usuario eliminado da 401 y los demas metodos dan 405 con Allow POST", async () => {
    const app = await startRefreshApp();
    try {
        const { body: first } = await app.signUp();
        const user = await app.repos.userRepository.findByEmail(EMAIL);
        assert.ok(user);
        await app.repos.refreshSessionRepository.deleteByUser(user.id);
        await app.repos.userRepository.delete(user.id);
        assert.equal((await app.refresh({ refreshToken: first.refreshToken })).status, 401);
        for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
            const response = await fetch(`${app.baseURL}/api/v1/auth/refresh-token`, { method });
            assert.equal(response.status, 405, method);
            assert.equal(response.headers.get("allow"), "POST", method);
        }
    } finally {
        await app.close();
    }
});

void test("R2: la renovacion no necesita Authorization y un Bearer invalido no la afecta", async () => {
    const app = await startRefreshApp();
    try {
        const { body: first } = await app.signUp();
        const response = await app.refresh(
            { refreshToken: first.refreshToken },
            { authorization: "Bearer basura.que.noes" },
        );
        assert.equal(response.status, 200);
    } finally {
        await app.close();
    }
});

void test("R3: la renovacion con cookie rota la cookie y no pone el token en el cuerpo", async () => {
    const app = await startRefreshApp();
    try {
        const { response: registered } = await app.signUp({ refreshTransport: "cookie" });
        const original = cookieValue(registered);
        assert.ok(original);
        const response = await app.refresh(undefined, withCookie(original));
        assert.equal(response.status, 200);
        const body = await readJson(response);
        assert.equal("refreshToken" in body, false);
        const rotated = cookieValue(response);
        assert.match(rotated ?? "", PATTERN);
        assert.notEqual(rotated, original);
        assert.equal(cookieOf(response).length, 1);
        assert.equal((await app.refresh({}, withCookie(rotated ?? ""))).status, 200);
    } finally {
        await app.close();
    }
});

void test("R3: cuerpo y cookie a la vez, ninguno o forma invalida dan 400 sin consultar el almacen", async () => {
    const app = await startRefreshApp();
    try {
        const { body: first } = await app.signUp();
        const token = first.refreshToken as string;
        const both = await app.refresh({ refreshToken: token }, withCookie(token));
        assert.equal(both.status, 400);
        assert.deepEqual(
            ((await readJson(both)).error as { details: { field: string }[] }).details[0].field,
            "refreshToken",
        );
        assert.equal((await app.refresh()).status, 400);
        assert.equal((await app.refresh({})).status, 400);
        assert.equal((await app.refresh({ refreshToken: 42 })).status, 400);
        assert.equal((await app.refresh({ refreshToken: "corto" })).status, 400);
        assert.equal((await app.refresh({ refreshToken: token, extra: true })).status, 400);
        assert.equal((await app.refresh(undefined, withCookie("corto"))).status, 400);
        assert.equal((await app.refresh({ refreshToken: token })).status, 200);
    } finally {
        await app.close();
    }
});

void test("R2: la query en la ruta se rechaza y un cuerpo que no es JSON da 415 antes de buscar el token", async () => {
    const app = await startRefreshApp();
    try {
        const query = await fetch(`${app.baseURL}/api/v1/auth/refresh-token?x=1`, { method: "POST" });
        assert.equal(query.status, 400);
        const text = await fetch(`${app.baseURL}/api/v1/auth/refresh-token`, {
            method: "POST",
            headers: { "content-type": "text/plain" },
            body: "x",
        });
        assert.equal(text.status, 415);
    } finally {
        await app.close();
    }
});
