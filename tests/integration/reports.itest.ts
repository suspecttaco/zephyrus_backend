import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { DataSource } from "typeorm";
import type { ComputePool } from "../../src/application/compute-pool.js";
import { Expense } from "../../src/domain/entities/expense.js";
import { ExpenseParticipation } from "../../src/domain/entities/expense-participation.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import { WorkerPoolComputePool } from "../../src/infrastructure/compute/worker-pool-compute-pool.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, testJwtConfig } from "../support/auth-support.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import {
    DEMO_GROUP_ID,
    DEMO_USER_ID,
    FIXTURE_CATEGORY_ID,
    OTHER_USER_ID,
    seedFixtures,
} from "../contracts/fixtures.js";
import { assertReportsTranscript, recordReportsTranscript } from "../contracts/reports-http-parity.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { testFolio } from "../support/folio.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

void test("R1/R2/R4/R6/R8: memoria y Postgres responden lo mismo, con las mismas cifras, en cada paso del recorrido de reportes", async () => {
    const memory = await recordReportsTranscript(memoryBackend);
    const postgres = await recordReportsTranscript(() => createPostgresBackend(dataSource));
    assertReportsTranscript(postgres);
    assert.equal(postgres.length, memory.length);
    for (const [index, step] of memory.entries()) {
        assert.deepEqual(postgres[index], step, `paso ${String(index)}: ${step.label}`);
    }
});

async function serve(pool: ComputePool): Promise<{ baseURL: string; token: string; close: () => Promise<void> }> {
    const { repos } = await createPostgresBackend(dataSource);
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: fakeClock().now });
    const app = createApp({
        ...repos,
        ...dormantProjection(repos),
        computePool: pool,
        requestLogging: false,
        auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
    });
    for (let index = 0; index < 5; index += 1) {
        const expense = Expense.create({
            id: randomUUID(),
            groupId: DEMO_GROUP_ID,
            folio: testFolio(),
            paidBy: DEMO_USER_ID,
            categoryId: FIXTURE_CATEGORY_ID,
            description: "gasto",
            amountInCents: 1000,
            date: new Date("2026-11-10T12:00:00Z"),
        });
        await repos.expenseRepository.save(expense);
        await repos.expenseParticipationRepository.save(
            ExpenseParticipation.create({
                id: randomUUID(),
                expenseId: expense.id,
                userId: OTHER_USER_ID,
                amountInCents: 400,
            }),
        );
    }
    const server: Server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("no address");
    return {
        baseURL: `http://127.0.0.1:${String(address.port)}`,
        token: (await tokenService.sign(DEMO_USER_ID)).accessToken,
        close: () =>
            new Promise<void>((resolve) => {
                server.close(() => {
                    resolve();
                });
                server.closeAllConnections();
            }),
    };
}

void test("R12: con un tiempo limite forzado (1 ms) los tres reportes sobre Postgres responden 504 gateway_timeout sin fugas", async () => {
    const pool = new WorkerPoolComputePool({
        driver: "workerpool",
        minWorkers: 0,
        maxWorkers: 1,
        queueMax: 5,
        taskTimeoutMs: 1,
        shutdownTimeoutMs: 1000,
    });
    const api = await serve(pool);
    try {
        for (const report of ["balance", "distribucion-gastos", "gasto-vs-presupuesto"]) {
            const response = await fetch(
                `${api.baseURL}/api/v1/reportes/${report}?grupo=${DEMO_GROUP_ID}&mes=2026-11`,
                {
                    headers: { authorization: `Bearer ${api.token}` },
                },
            );
            const text = await response.text();
            assert.equal(response.status, 504, report);
            assert.deepEqual(JSON.parse(text), {
                error: { code: "gateway_timeout", message: "The operation took too long to complete." },
            });
            assert.doesNotMatch(text, /reports\.|compute|stack|cause/i);
        }
    } finally {
        await api.close();
        await pool.close();
    }
});

void test("R5: con un pool de hilos real y datos de Postgres el reporte responde 200 con las cifras del hogar", async () => {
    const pool = new WorkerPoolComputePool({
        driver: "workerpool",
        minWorkers: 0,
        maxWorkers: 2,
        queueMax: 10,
        taskTimeoutMs: 30_000,
        shutdownTimeoutMs: 1000,
    });
    const api = await serve(pool);
    try {
        const response = await fetch(
            `${api.baseURL}/api/v1/reportes/distribucion-gastos?grupo=${DEMO_GROUP_ID}&mes=2026-11`,
            { headers: { authorization: `Bearer ${api.token}` } },
        );
        assert.equal(response.status, 200);
        const { data } = (await response.json()) as { data: { household: Record<string, unknown> } };
        assert.equal(data.household.expenseCount, 5);
        assert.equal(data.household.totalInCents, 5000);
        assert.deepEqual(data.household.byPerson, [
            { userId: DEMO_USER_ID, paidInCents: 5000, owedInCents: 3000 },
            { userId: OTHER_USER_ID, paidInCents: 0, owedInCents: 2000 },
        ]);
    } finally {
        await api.close();
        await pool.close();
    }
});

void test("N103 R1/R3/R4: balance y distribucion personales sobre Postgres traen solo lo del solicitante", async () => {
    const pool = new WorkerPoolComputePool({
        driver: "workerpool",
        minWorkers: 0,
        maxWorkers: 1,
        queueMax: 5,
        taskTimeoutMs: 30_000,
        shutdownTimeoutMs: 1000,
    });
    const api = await serve(pool);
    const headers = { authorization: `Bearer ${api.token}`, "content-type": "application/json" };
    const call = async (path: string, body?: unknown): Promise<Record<string, unknown>> => {
        const response = await fetch(`${api.baseURL}/api/v1${path}`, {
            method: body === undefined ? "GET" : "POST",
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        assert.ok(response.ok, `${path}: ${String(response.status)}`);
        return (await response.json()) as Record<string, unknown>;
    };
    try {
        const account = await call("/cuentas", { name: "Efectivo", type: "CASH" });
        const movements = `/cuentas/${String(account.id)}/movimientos`;
        await call(movements, { type: "INCOME", amountInCents: 1000, description: "a", date: "2026-11-02T15:00:00Z" });
        await call(movements, { type: "EXPENSE", amountInCents: 300, description: "b", date: "2026-11-05T15:00:00Z" });
        await call(movements, { type: "EXPENSE", amountInCents: 50, description: "c", date: "2026-10-05T15:00:00Z" });

        const balance = (await call("/reportes/personal/balance")).data as { personal: Record<string, unknown> };
        assert.equal(balance.personal.netWorthInCents, 650);
        const distribution = (await call("/reportes/personal/distribucion-gastos?mes=2026-11")).data as {
            period: unknown;
            personal: { totalInCents: number; byAccount: unknown[] };
        };
        assert.deepEqual(distribution.period, { from: "2026-11-01T06:00:00.000Z", to: "2026-12-01T06:00:00.000Z" });
        assert.equal(distribution.personal.totalInCents, 300);
        assert.deepEqual(distribution.personal.byAccount, [
            { accountId: account.id, name: "Efectivo", totalInCents: 300, percent: 100 },
        ]);
    } finally {
        await api.close();
        await pool.close();
    }
});
