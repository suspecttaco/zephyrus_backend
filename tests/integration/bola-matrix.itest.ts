import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { User } from "../../src/domain/entities/user.js";
import type { UserRole } from "../../src/domain/enums.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, forgeToken, serve, testJwtConfig, VALID_HEADER, validClaims } from "../support/auth-support.js";
import type { RunningApp } from "../support/auth-support.js";
import { BOLA_ROWS } from "../support/bola-matrix.js";
import { runCells } from "../support/bola-runner.js";
import type { CellResult } from "../support/bola-runner.js";
import {
    assertAdminAsymmetry,
    assertAnonymous,
    assertBodyIds,
    assertBodyUniformity,
    assertCellInvariants,
    assertCells,
    assertDeletedRows,
    assertEffects,
    assertListings,
    assertMemberOracle,
    assertQueryIds,
    assertUniformity,
    assertUnsupportedMethods,
} from "../support/bola-scenarios.js";
import { ACTORS } from "../support/bola-world.js";
import type { BolaHarness } from "../support/bola-world.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";

const clock = fakeClock();
const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: clock.now });

let dataSource: DataSource;
let running: RunningApp;
let harness: BolaHarness;

before(async () => {
    dataSource = await openTestDataSource();
    await resetTables(dataSource);
    const repos = createPostgresRepositories(dataSource);
    running = await serve(
        createApp({
            computePool: new InlineComputePool(),
            ...repos,
            ...dormantProjection(repos),
            requestLogging: false,
            auth: {
                userRepository: repos.userRepository,
                passwordHasher: fastPasswordHasher(),
                tokenService,
                now: clock.now,
            },
        }),
    );
    harness = {
        send: (method, path, options = {}) =>
            fetch(`${running.baseURL}${path}`, {
                method,
                headers: {
                    ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
                    ...(options.body !== undefined || options.rawBody !== undefined
                        ? { "content-type": "application/json" }
                        : {}),
                },
                body: options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
            }),
        addUser: async (role: UserRole, email?: string) => {
            const user = User.create({
                id: randomUUID(),
                email: email ?? `user-${randomUUID().slice(0, 8)}@example.test`,
                passwordHash: "not-a-real-hash",
                name: "Test User",
                role,
            });
            await repos.userRepository.save(user);
            return user;
        },
        tokenOf: async (user) => (await tokenService.sign(user.id)).accessToken,
        repos,
    };
});

after(async () => {
    await running.close();
    await dataSource.destroy();
});

let cells: CellResult[] | undefined;
const allCells = async (): Promise<CellResult[]> => (cells ??= await runCells(harness));

void test("la matriz recorre las 135 operaciones con seis actores sobre Postgres y cada celda da el estado de la politica", async () => {
    const started = process.hrtime.bigint();
    const results = await allCells();
    assertCells(results);
    assertCellInvariants(results);
    assert.equal(BOLA_ROWS.length * ACTORS.length, results.length);
    console.log(
        `bola-matrix postgres: ${String(results.length)} celdas en ${String(Number((process.hrtime.bigint() - started) / 1_000_000n))} ms`,
    );
});

void test("una escritura denegada no cambia la huella del hogar sobre Postgres", async () => {
    assertEffects(await allCells());
});

void test("sin token valido toda operacion protegida responde 401 con el mismo cuerpo sobre Postgres", async () => {
    await assertAnonymous(harness, [
        "no-es-un-jwt",
        forgeToken(VALID_HEADER, validClaims(clock), "otro-secreto-de-firma-0123456789abcdef"),
        "TOKEN_USUARIO_A_SIMULADO",
    ]);
});

void test("un ajeno recibe lo mismo con un id existente, inexistente, mal formado o en mayusculas sobre Postgres", async () => {
    assert.ok((await assertUniformity(harness)) > 1200);
});

void test("los ids del cuerpo y de la consulta se validan contra el actor sobre Postgres", async () => {
    await assertBodyIds(harness);
    await assertBodyUniformity(harness);
    await assertQueryIds(harness);
});

void test("listados, bandeja, eventos por hogar y administrador global sobre Postgres", async () => {
    await assertListings(harness);
    await assertAdminAsymmetry(harness);
});

void test("filas eliminadas, metodos no declarados y alta de miembros sobre Postgres", async () => {
    await assertDeletedRows(harness);
    await assertUnsupportedMethods(harness);
    await assertMemberOracle(harness);
});
