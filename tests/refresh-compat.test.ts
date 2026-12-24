import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { readJson } from "./helpers.js";
import { cookieOf, startRefreshApp } from "./support/refresh-http.js";

const PREVIOUS_KEYS = ["accessToken", "expiresIn", "tokenType", "user"];

void test("R16: register y login conservan las claves, tipos y codigos previos y solo suman los campos opcionales", async () => {
    const app = await startRefreshApp();
    try {
        const registered = await app.signUp();
        assert.equal(registered.response.status, 201);
        const login = await app.signIn();
        assert.equal(login.response.status, 200);
        for (const body of [registered.body, login.body]) {
            const previous = Object.fromEntries(PREVIOUS_KEYS.map((key) => [key, body[key]]));
            assert.deepEqual(Object.keys(previous), PREVIOUS_KEYS);
            assert.equal(previous.tokenType, "Bearer");
            assert.equal(previous.expiresIn, 900);
            assert.equal(typeof previous.accessToken, "string");
            assert.deepEqual(Object.keys(previous.user as object), [
                "id",
                "email",
                "name",
                "role",
                "createdAt",
                "emailVerified",
            ]);
            assert.deepEqual(
                Object.keys(body)
                    .filter((key) => !PREVIOUS_KEYS.includes(key))
                    .sort(),
                ["refreshExpiresIn", "refreshToken"],
            );
        }
    } finally {
        await app.close();
    }
});

void test("R16: un cliente que no envia refreshTransport recibe refreshToken en el cuerpo y ninguna cookie", async () => {
    const app = await startRefreshApp();
    try {
        const { response, body } = await app.signUp();
        assert.equal(typeof body.refreshToken, "string");
        assert.deepEqual(cookieOf(response), []);
    } finally {
        await app.close();
    }
});

void test("R16: logout, me y las respuestas de error mantienen forma y codigos", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        const me = await app.me(body.accessToken as string);
        assert.deepEqual(Object.keys(await readJson(me)).sort(), [
            "createdAt",
            "email",
            "emailVerified",
            "id",
            "name",
            "role",
        ]);
        assert.equal((await app.logoutWith(body.accessToken as string, {})).status, 204);
        const denied = await app.me(body.accessToken as string);
        assert.equal(denied.status, 401);
        assert.deepEqual(Object.keys((await readJson(denied)).error as object).sort(), ["code", "message"]);
        assert.equal((await app.postJson("/api/v1/auth/login", { email: "a@b.co" })).status, 400);
        assert.equal((await app.signIn({ password: "Mala12345" })).response.status, 401);
    } finally {
        await app.close();
    }
});

void test("R16: un refreshToken con forma invalida da 400 sin contar fallo del limite ni consultar el almacen", async () => {
    const app = await startRefreshApp({ rateLimit: { maxAttempts: 1, windowSeconds: 900 } });
    try {
        const { body } = await app.signUp();
        for (const value of ["smoke_test_token", "x", "", 7, null, "a".repeat(44)]) {
            assert.equal((await app.refresh({ refreshToken: value })).status, 400, String(value));
        }
        assert.equal((await app.refresh({ refreshToken: body.refreshToken })).status, 200);
    } finally {
        await app.close();
    }
});

void test("R16: POST /usuarios sigue rechazando refreshTransport (el campo solo existe en el registro publico)", async () => {
    const app = await startRefreshApp();
    try {
        const { body } = await app.signUp();
        const user = await app.repos.userRepository.findByEmail("ana@example.com");
        assert.ok(user);
        await app.repos.userRepository.save(user.withRole(UserRole.HOUSEHOLD_ADMIN));
        const response = await fetch(`${app.baseURL}/api/v1/usuarios`, {
            method: "POST",
            headers: { authorization: `Bearer ${String(body.accessToken)}`, "content-type": "application/json" },
            body: JSON.stringify({
                email: "nuevo@example.com",
                password: "Clave1234",
                name: "Nuevo",
                refreshTransport: "cookie",
            }),
        });
        assert.equal(response.status, 400);
    } finally {
        await app.close();
    }
});
