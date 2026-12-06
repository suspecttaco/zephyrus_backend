import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { User } from "../../src/domain/entities/user.js";
import { UserRole } from "../../src/domain/enums.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, serve, testJwtConfig, VALID_HEADER, validClaims, forgeToken } from "../support/auth-support.js";
import type { RunningApp } from "../support/auth-support.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";

const { HOUSEHOLD_ADMIN, MEMBER, READER } = UserRole;
const clock = fakeClock();
const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: clock.now });

let dataSource: DataSource;
let repos: ReturnType<typeof createPostgresRepositories>;
let running: RunningApp;

before(async () => {
    dataSource = await openTestDataSource();
    repos = createPostgresRepositories(dataSource);
    running = await serve(
        createApp({
            computePool: new InlineComputePool(),
            ...repos,
            ...dormantProjection(repos),
            requestLogging: false,
            auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
        }),
    );
});

after(async () => {
    await running.close();
    await dataSource.destroy();
});

beforeEach(async () => {
    await resetTables(dataSource);
});

async function addUser(role: UserRole, email: string): Promise<{ user: User; token: string }> {
    const user = User.create({ id: randomUUID(), email, passwordHash: "not-a-real-hash", name: email, role });
    await repos.userRepository.save(user);
    return { user, token: (await tokenService.sign(user.id)).accessToken };
}

function send(method: string, path: string, token: string, body?: unknown): Promise<Response> {
    return fetch(`${running.baseURL}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

const changeRole = (token: string, id: string, role: string) =>
    send("PATCH", `/api/v1/usuarios/${id}/rol`, token, { role });

async function adminCount(): Promise<number> {
    const [row] = await dataSource.query<{ count: string }[]>(
        `SELECT count(*) FROM users WHERE role = 'HOUSEHOLD_ADMIN'`,
    );
    return Number(row.count);
}

void test("el administrador cambia un rol sobre Postgres y la lectura posterior lo confirma", async () => {
    const admin = await addUser(HOUSEHOLD_ADMIN, "admin@example.test");
    const target = await addUser(MEMBER, "target@example.test");
    for (const role of [READER, HOUSEHOLD_ADMIN, MEMBER]) {
        const response = await changeRole(admin.token, target.user.id, role);
        assert.equal(response.status, 200);
        const reread = await send("GET", `/api/v1/usuarios/${target.user.id}`, admin.token);
        assert.equal(((await reread.json()) as { role: string }).role, role);
        const [row] = await dataSource.query<{ role: string }[]>(`SELECT role FROM users WHERE id = $1`, [
            target.user.id,
        ]);
        assert.equal(row.role, role);
    }
});

void test("el rol se lee de la base en cada petición: un UPDATE directo y un cambio por la API rigen con el mismo token", async () => {
    const admin = await addUser(HOUSEHOLD_ADMIN, "admin@example.test");
    const user = await addUser(MEMBER, "user@example.test");
    assert.equal((await send("GET", "/api/v1/usuarios", user.token)).status, 403);

    await dataSource.query(`UPDATE users SET role = 'HOUSEHOLD_ADMIN' WHERE id = $1`, [user.user.id]);
    assert.equal((await send("GET", "/api/v1/usuarios", user.token)).status, 200);

    assert.equal((await changeRole(admin.token, user.user.id, READER)).status, 200);
    assert.equal((await send("GET", "/api/v1/usuarios", user.token)).status, 403);
});

void test("un claim role forjado en el token no concede privilegios sobre Postgres", async () => {
    const reader = await addUser(READER, "reader@example.test");
    const forged = forgeToken(VALID_HEADER, validClaims(clock, { sub: reader.user.id, role: HOUSEHOLD_ADMIN }));
    assert.equal((await send("GET", "/api/v1/usuarios", forged)).status, 403);
});

void test("el id propio en mayúsculas da el mismo 409 de auto-cambio que en memoria", async () => {
    const admin = await addUser(HOUSEHOLD_ADMIN, "admin@example.test");
    await addUser(HOUSEHOLD_ADMIN, "other@example.test");
    assert.equal((await changeRole(admin.token, admin.user.id.toUpperCase(), MEMBER)).status, 409);
    assert.equal(
        (
            (await (await send("GET", `/api/v1/usuarios/${admin.user.id.toUpperCase()}`, admin.token)).json()) as {
                id: string;
            }
        ).id,
        admin.user.id,
    );
    assert.equal(await adminCount(), 2);
});

void test("el listado pagina y ordena con datos reales de Postgres", async () => {
    const admin = await addUser(HOUSEHOLD_ADMIN, "a-admin@example.test");
    for (let index = 0; index < 6; index += 1) await addUser(MEMBER, `m${String(index)}@example.test`);
    const read = async (query: string) =>
        (await (await send("GET", `/api/v1/usuarios${query}`, admin.token)).json()) as {
            data: { email: string }[];
            total: number;
            totalPages: number;
            page: number;
        };
    const first = await read("?limit=3&sortBy=email&order=asc");
    assert.deepEqual(
        first.data.map((user) => user.email),
        ["a-admin@example.test", "m0@example.test", "m1@example.test"],
    );
    assert.deepEqual([first.total, first.totalPages, first.page], [7, 3, 1]);
    const last = await read("?limit=3&sortBy=email&order=asc&page=3");
    assert.deepEqual(
        last.data.map((user) => user.email),
        ["m5@example.test"],
    );
    assert.deepEqual((await read("?limit=3&page=9")).data, []);
});

for (let attempt = 1; attempt <= 3; attempt += 1) {
    void test(`dos administradores que se degradan a la vez dejan siempre uno (repetición ${String(attempt)})`, async () => {
        const first = await addUser(HOUSEHOLD_ADMIN, "first@example.test");
        const second = await addUser(HOUSEHOLD_ADMIN, "second@example.test");
        const responses = await Promise.all([
            changeRole(first.token, second.user.id, MEMBER),
            changeRole(second.token, first.user.id, MEMBER),
        ]);
        const statuses = responses.map((response) => response.status).sort();
        assert.equal(statuses[0], 200);
        assert.ok(statuses[1] === 409 || statuses[1] === 403, `estados ${statuses.join(", ")}`);
        assert.equal(await adminCount(), 1);
    });
}

void test("varios cambios simultáneos sobre usuarios distintos terminan todos bien sin interbloqueo", async () => {
    const admin = await addUser(HOUSEHOLD_ADMIN, "admin@example.test");
    await addUser(HOUSEHOLD_ADMIN, "spare@example.test");
    const targets = await Promise.all([1, 2, 3, 4].map((index) => addUser(MEMBER, `t${String(index)}@example.test`)));
    const responses = await Promise.all(targets.map((target) => changeRole(admin.token, target.user.id, READER)));
    assert.deepEqual(
        responses.map((response) => response.status),
        [200, 200, 200, 200],
    );
    const [row] = await dataSource.query<{ count: string }[]>(`SELECT count(*) FROM users WHERE role = 'READER'`);
    assert.equal(Number(row.count), 4);
});
