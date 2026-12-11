import { test } from "node:test";
import assert from "node:assert/strict";
import { hashRefreshToken } from "../src/domain/refresh-token.js";
import { LoginThrottle } from "../src/application/login-throttle.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { readJson } from "./helpers.js";
import { EMAIL, cookieOf, cookieValue, startRefreshApp } from "./support/refresh-http.js";

const PATTERN = /^[A-Za-z0-9_-]{43}$/;
const WEEK_SECONDS = 7 * 24 * 3600;

async function familiesOf(app: Awaited<ReturnType<typeof startRefreshApp>>): Promise<number> {
    const user = await app.repos.userRepository.findByEmail(EMAIL);
    if (!user) return 0;
    return (await app.repos.refreshSessionRepository.activeFamilies(user.id, app.clock.now())).length;
}

void test("R1: el registro abre una familia y devuelve refreshToken y refreshExpiresIn sin tocar los campos previos", async () => {
    const app = await startRefreshApp();
    try {
        const { response, body } = await app.signUp();
        assert.equal(response.status, 201);
        assert.equal(body.tokenType, "Bearer");
        assert.equal(body.expiresIn, 900);
        assert.match(body.refreshToken as string, PATTERN);
        assert.equal(body.refreshExpiresIn, WEEK_SECONDS);
        assert.equal(cookieOf(response).length, 0);
        assert.equal(await familiesOf(app), 1);
        const stored = await app.repos.refreshSessionRepository.findByHashForUpdate(
            hashRefreshToken(body.refreshToken as string),
        );
        assert.equal(stored?.userId, (body.user as { id: string }).id);
    } finally {
        await app.close();
    }
});

void test("R1: el login devuelve una familia nueva por cada sesion", async () => {
    const app = await startRefreshApp();
    try {
        await app.signUp();
        const first = await app.signIn();
        const second = await app.signIn();
        assert.equal(first.response.status, 200);
        assert.equal(first.body.refreshExpiresIn, WEEK_SECONDS);
        assert.notEqual(first.body.refreshToken, second.body.refreshToken);
        assert.equal(await familiesOf(app), 3);
    } finally {
        await app.close();
    }
});

void test("R1: con refreshTransport cookie el cuerpo no lleva el token y Set-Cookie trae uno de 43 caracteres", async () => {
    const app = await startRefreshApp();
    try {
        const registered = await app.signUp({ refreshTransport: "cookie" });
        assert.equal(registered.response.status, 201);
        assert.equal("refreshToken" in registered.body, false);
        assert.equal(registered.body.refreshExpiresIn, WEEK_SECONDS);
        assert.match(cookieValue(registered.response) ?? "", PATTERN);

        const login = await app.signIn({ refreshTransport: "cookie" });
        assert.equal("refreshToken" in login.body, false);
        const cookies = cookieOf(login.response);
        assert.equal(cookies.length, 1);
        assert.match(
            cookies[0],
            /^zx_refresh=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/api\/v1\/auth; Max-Age=604800$/,
        );
    } finally {
        await app.close();
    }
});

void test("R1: refreshTransport body explicito equivale al valor por defecto y un valor desconocido da 400", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp({ refreshTransport: "body" });
        assert.match(body.refreshToken as string, PATTERN);
        const bad = await app.signIn({ refreshTransport: "header" });
        assert.equal(bad.response.status, 400);
        assert.equal(cookieOf(bad.response).length, 0);
        assert.equal(await familiesOf(app), 1);
    } finally {
        await app.close();
    }
});

void test("R1: el login fallido (401) y el registro duplicado (409) no crean familia ni cookie", async () => {
    const app = await startRefreshApp();
    try {
        await app.signUp();
        const wrong = await app.signIn({ password: "Otra12345", refreshTransport: "cookie" });
        assert.equal(wrong.response.status, 401);
        assert.equal(cookieOf(wrong.response).length, 0);
        const duplicate = await app.signUp({ refreshTransport: "cookie" });
        assert.equal(duplicate.response.status, 409);
        assert.equal(cookieOf(duplicate.response).length, 0);
        const invalid = await app.postJson("/api/v1/auth/register", { email: EMAIL, refreshTransport: "cookie" });
        assert.equal(invalid.status, 400);
        assert.equal(await familiesOf(app), 1);
    } finally {
        await app.close();
    }
});

void test("R1: un login bloqueado por el limite (429) no abre familia ni emite cookie", async () => {
    const throttle = new LoginThrottle(new MemoryLoginAttemptStore(() => 0), {
        maxAttempts: 1,
        maxAttemptsPerIp: 5,
        windowSeconds: 900,
    });
    const app = await startRefreshApp({ startOptions: { loginThrottle: throttle } });
    try {
        await app.signUp();
        assert.equal((await app.signIn({ password: "Otra12345" })).response.status, 401);
        const blocked = await app.signIn({ refreshTransport: "cookie" });
        assert.equal(blocked.response.status, 429);
        assert.ok(blocked.response.headers.get("retry-after"));
        assert.equal(cookieOf(blocked.response).length, 0);
        assert.equal(await familiesOf(app), 1);
    } finally {
        await app.close();
    }
});

void test("R1: la respuesta de registro lleva no-store y el access token sigue abriendo /auth/me", async () => {
    const app = await startRefreshApp();
    try {
        const { response, body } = await app.signUp();
        assert.equal(response.headers.get("cache-control"), "no-store");
        const me = await app.me(body.accessToken as string);
        assert.equal(me.status, 200);
        assert.equal(((await readJson(me)) as { email: string }).email, EMAIL);
    } finally {
        await app.close();
    }
});
