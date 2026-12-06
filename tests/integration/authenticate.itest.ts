import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { LoginUser } from "../../src/application/use-cases/login-user.js";
import { RegisterUser } from "../../src/application/use-cases/register-user.js";
import type { User } from "../../src/domain/entities/user.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { seedDevelopmentData } from "../../src/infrastructure/seed/development-seed.js";
import { ERROR_MESSAGES } from "../../src/presentation/http.js";
import {
    buildAuthTestApp,
    fakeClock,
    forgeToken,
    rawRequest,
    serve,
    testJwtConfig,
    VALID_HEADER,
    validClaims,
} from "../support/auth-support.js";
import type { RunningApp } from "../support/auth-support.js";
import { SEED_TEST_PASSWORD, fastPasswordHasher, seedInputs } from "../support/hasher-support.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";

const ME = "/api/v1/test/me";
const hasher = fastPasswordHasher();
const clock = fakeClock();
const service = createJwtTokenService(testJwtConfig(), { now: clock.now });

let dataSource: DataSource;
let repos: ReturnType<typeof createPostgresRepositories>;
let running: RunningApp;
const lookups: string[] = [];

before(async () => {
    dataSource = await openTestDataSource();
    repos = createPostgresRepositories(dataSource);
    const countingRepository = {
        findById: (id: string): Promise<User | null> => {
            lookups.push(id);
            return repos.userRepository.findById(id);
        },
    };
    running = await serve(
        buildAuthTestApp({
            tokenService: service,
            userRepository: countingRepository,
            loginUser: new LoginUser(repos.userRepository, hasher),
            registerUser: new RegisterUser(repos.userRepository, hasher),
        }),
    );
});

after(async () => {
    await running.close();
    await dataSource.destroy();
});

beforeEach(async () => {
    await resetTables(dataSource);
    lookups.length = 0;
});

function me(token: string) {
    return rawRequest(running.baseURL, { path: ME, headers: { Authorization: `Bearer ${token}` } });
}

async function register(email: string): Promise<User> {
    return new RegisterUser(repos.userRepository, hasher).execute({
        email,
        password: "Contrasena123",
        name: "Ana",
    });
}

const UNAUTHORIZED = { error: { code: "unauthorized", message: ERROR_MESSAGES.unauthorized } };

void test("un usuario registrado con su token ve el rol de la fila", async () => {
    const user = await register("ana@example.test");
    const { accessToken } = await service.sign(user.id);
    const response = await me(accessToken);
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(response.text), { ownerUserId: user.id, role: "MEMBER", ipAddress: "127.0.0.1" });
});

void test("cambiar el rol en la base surte efecto en la misma petición con el mismo token", async () => {
    const user = await register("ana@example.test");
    const { accessToken } = await service.sign(user.id);
    assert.deepEqual(JSON.parse((await me(accessToken)).text), {
        ownerUserId: user.id,
        role: "MEMBER",
        ipAddress: "127.0.0.1",
    });
    await dataSource.query(`UPDATE users SET role = 'HOUSEHOLD_ADMIN' WHERE id = $1`, [user.id]);
    assert.deepEqual(JSON.parse((await me(accessToken)).text), {
        ownerUserId: user.id,
        role: "HOUSEHOLD_ADMIN",
        ipAddress: "127.0.0.1",
    });
    await dataSource.query(`UPDATE users SET role = 'MEMBER' WHERE id = $1`, [user.id]);
    assert.deepEqual(JSON.parse((await me(accessToken)).text), {
        ownerUserId: user.id,
        role: "MEMBER",
        ipAddress: "127.0.0.1",
    });
});

void test("eliminar al usuario da el 401 uniforme con el mismo token", async () => {
    const user = await register("ana@example.test");
    const { accessToken } = await service.sign(user.id);
    assert.equal((await me(accessToken)).status, 200);
    await dataSource.query(`DELETE FROM users WHERE id = $1`, [user.id]);
    const response = await me(accessToken);
    assert.equal(response.status, 401);
    assert.deepEqual(JSON.parse(response.text), UNAUTHORIZED);
    assert.equal(response.headers["www-authenticate"], "Bearer");
});

void test("un token firmado para un UUID inexistente da el mismo 401", async () => {
    const forged = forgeToken(VALID_HEADER, validClaims(clock, { sub: randomUUID() }));
    const response = await me(forged);
    assert.equal(response.status, 401);
    assert.deepEqual(JSON.parse(response.text), UNAUTHORIZED);
    assert.equal(lookups.length, 1);
});

void test("flujo completo con el seed, login de admin y de demo, y rol de la base", async () => {
    await seedDevelopmentData({ ...repos, ...seedInputs() });
    const loginAs = async (email: string) => {
        const response = await rawRequest(running.baseURL, {
            method: "POST",
            path: "/api/v1/test/login",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email, password: SEED_TEST_PASSWORD }),
        });
        assert.equal(response.status, 200, response.text);
        return (JSON.parse(response.text) as { accessToken: string }).accessToken;
    };

    const admin = JSON.parse((await me(await loginAs("admin@zephyrus.test"))).text) as Record<string, unknown>;
    assert.equal(admin.role, "HOUSEHOLD_ADMIN");
    const demo = JSON.parse((await me(await loginAs("demo@zephyrus.test"))).text) as Record<string, unknown>;
    assert.equal(demo.role, "MEMBER");
    assert.notEqual(admin.ownerUserId, demo.ownerUserId);
});

void test("20 peticiones concurrentes con el mismo token dan 200 y una consulta cada una", async () => {
    const user = await register("ana@example.test");
    const { accessToken } = await service.sign(user.id);
    const responses = await Promise.all(Array.from({ length: 20 }, () => me(accessToken)));
    assert.deepEqual(
        responses.map((response) => response.status),
        Array.from({ length: 20 }, () => 200),
    );
    assert.equal(lookups.length, 20);
});

void test("con un token inválido no se consulta la base", async () => {
    const user = await register("ana@example.test");
    const { accessToken } = await service.sign(user.id);
    const baseline = lookups.length;
    assert.equal((await me(`${accessToken.slice(0, -4)}AAAA`)).status, 401);
    assert.equal((await me(forgeToken(VALID_HEADER, validClaims(clock, { sub: "admin" })))).status, 401);
    assert.equal((await rawRequest(running.baseURL, { path: ME })).status, 401);
    clock.advance(3600);
    assert.equal((await me(accessToken)).status, 401);
    clock.advance(-3600);
    assert.equal(lookups.length, baseline);
});
