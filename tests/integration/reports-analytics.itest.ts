import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { DataSource } from "typeorm";
import type { ComputePool } from "../../src/application/compute-pool.js";
import { ExpenseParticipation } from "../../src/domain/entities/expense-participation.js";
import { Expense } from "../../src/domain/entities/expense.js";
import { pairOf } from "../../src/domain/cross-balance-deltas.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { WorkerPoolComputePool } from "../../src/infrastructure/compute/worker-pool-compute-pool.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, testJwtConfig } from "../support/auth-support.js";
import {
    DEMO_GROUP_ID,
    DEMO_USER_ID,
    FIXTURE_CATEGORY_ID,
    OTHER_USER_ID,
    seedFixtures,
} from "../contracts/fixtures.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { testFolio } from "../support/folio.js";

const NOW = new Date("2026-11-24T18:00:00Z");

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

type Repos = Awaited<ReturnType<typeof createPostgresBackend>>["repos"];

const PLAN: [string, string, number, number][] = [
    ["2026-09-10T12:00:00Z", DEMO_USER_ID, 3000, 1200],
    ["2026-10-05T12:00:00Z", OTHER_USER_ID, 1200, 400],
    ["2026-10-20T12:00:00Z", DEMO_USER_ID, 800, 0],
    ["2026-11-10T12:00:00Z", DEMO_USER_ID, 500, 500],
];

async function seed(repos: Repos): Promise<void> {
    for (const [date, paidBy, amountInCents, otherShare] of PLAN) {
        const expense = Expense.create({
            id: randomUUID(),
            groupId: DEMO_GROUP_ID,
            folio: testFolio(),
            paidBy,
            categoryId: FIXTURE_CATEGORY_ID,
            description: "gasto",
            amountInCents,
            date: new Date(date),
        });
        await repos.expenseRepository.save(expense);
        if (otherShare > 0) {
            await repos.expenseParticipationRepository.save(
                ExpenseParticipation.create({
                    id: randomUUID(),
                    expenseId: expense.id,
                    userId: paidBy === DEMO_USER_ID ? OTHER_USER_ID : DEMO_USER_ID,
                    amountInCents: otherShare,
                }),
            );
        }
    }
    await repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [
        pairOf(OTHER_USER_ID, DEMO_USER_ID, Money.fromCents(1700)),
    ]);
}

async function serve(
    repos: Repos,
    pool: ComputePool,
): Promise<{ baseURL: string; token: string; close: () => Promise<void> }> {
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: fakeClock().now });
    const app = createApp({
        ...repos,
        ...dormantProjection(repos),
        computePool: pool,
        now: () => NOW,
        requestLogging: false,
        auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
    });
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

function workerPool(taskTimeoutMs: number): WorkerPoolComputePool {
    return new WorkerPoolComputePool({
        driver: "workerpool",
        minWorkers: 0,
        maxWorkers: 2,
        queueMax: 10,
        taskTimeoutMs,
        shutdownTimeoutMs: 1000,
    });
}

const analytics = (baseURL: string, token: string, query = "") =>
    fetch(`${baseURL}/api/v1/reportes/analitica?grupo=${DEMO_GROUP_ID}${query}`, {
        headers: { authorization: `Bearer ${token}` },
    });

interface AnalyticsBody {
    asOf: string;
    series: { month: string; totalInCents: number; complete: boolean }[];
    summary: { totalInCents: number };
    members: { userId: string; paidInCents: number }[];
    debts: { edges: { debtorId: string; creditorId: string; amountInCents: number }[] };
}

async function memoryBody(): Promise<{ data: AnalyticsBody }> {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    await seed(repos);
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: fakeClock().now });
    const pool = workerPool(30_000);
    const app = createApp({
        ...repos,
        ...dormantProjection(repos),
        computePool: pool,
        now: () => NOW,
        requestLogging: false,
        auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
    });
    const server: Server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("no address");
    try {
        const token = (await tokenService.sign(DEMO_USER_ID)).accessToken;
        return (await (await analytics(`http://127.0.0.1:${String(address.port)}`, token)).json()) as {
            data: AnalyticsBody;
        };
    } finally {
        server.close();
        server.closeAllConnections();
        await pool.close();
    }
}

void test("R1/R3/R6/R7/R9: con un pool de hilos real Postgres responde las cifras del hogar y el mismo cuerpo que memoria", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    await seed(repos);
    const pool = workerPool(30_000);
    const api = await serve(repos, pool);
    try {
        const response = await analytics(api.baseURL, api.token);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const body = (await response.json()) as { data: AnalyticsBody };
        const { data } = body;
        assert.deepEqual(
            data.series.map((row) => [row.month, row.totalInCents, row.complete]),
            [
                ["2026-06", 0, true],
                ["2026-07", 0, true],
                ["2026-08", 0, true],
                ["2026-09", 3000, true],
                ["2026-10", 2000, true],
                ["2026-11", 500, false],
            ],
        );
        assert.equal(data.summary.totalInCents, 5500);
        assert.deepEqual(data.debts.edges, [
            { debtorId: OTHER_USER_ID, creditorId: DEMO_USER_ID, amountInCents: 1700 },
        ]);
        const paid = data.members.map((member) => [member.userId, member.paidInCents]);
        assert.deepEqual(paid, [
            [DEMO_USER_ID, 4300],
            [OTHER_USER_ID, 1200],
        ]);
        assert.doesNotMatch(JSON.stringify(body), /personal|accounts|name|email/);
        const expected = await memoryBody();
        assert.deepEqual({ ...data, asOf: undefined }, { ...expected.data, asOf: undefined });
    } finally {
        await api.close();
        await pool.close();
    }
});

void test("R10: con un tiempo limite forzado (1 ms) la analitica sobre Postgres responde 504 gateway_timeout sin fugas", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    await seed(repos);
    const pool = workerPool(1);
    const api = await serve(repos, pool);
    try {
        const response = await analytics(api.baseURL, api.token, "&mes=2026-11");
        const text = await response.text();
        assert.equal(response.status, 504);
        assert.deepEqual(JSON.parse(text), {
            error: { code: "gateway_timeout", message: "The operation took too long to complete." },
        });
        assert.doesNotMatch(text, /reports\.|compute|stack|cause/i);
    } finally {
        await api.close();
        await pool.close();
    }
});
