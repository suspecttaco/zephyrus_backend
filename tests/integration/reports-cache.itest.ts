import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { DataSource } from "typeorm";
import { Budget } from "../../src/domain/entities/budget.js";
import { loadCacheConfig } from "../../src/infrastructure/cache/cache-config.js";
import { createCacheLayer } from "../../src/infrastructure/cache/index.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { loadRedisConfig } from "../../src/infrastructure/connections/redis-config.js";
import { createRedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { Singleton } from "../../src/infrastructure/connections/singleton.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, testJwtConfig } from "../support/auth-support.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

const BASE_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";
const REDIS_URL = new URL(BASE_URL).pathname.length > 1 ? BASE_URL : `${BASE_URL.replace(/\/$/, "")}/9`;

function reachable(url: string): Promise<boolean> {
    const { hostname, port } = new URL(url);
    return new Promise((resolve) => {
        const socket = connect({ host: hostname, port: Number(port || 6379) });
        const finish = (ok: boolean): void => {
            socket.destroy();
            resolve(ok);
        };
        socket.setTimeout(1000, () => {
            finish(false);
        });
        socket.once("connect", () => {
            finish(true);
        });
        socket.once("error", () => {
            finish(false);
        });
    });
}

let dataSource: DataSource;
let skip: string | false = false;
let handle: Singleton<RedisConnection> | undefined;
const known = new Set<string>();

before(async () => {
    dataSource = await openTestDataSource();
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[reports-cache.itest] ${skip}`);
        return;
    }
    const config = loadRedisConfig({ REDIS_URL });
    if (!config.enabled) throw new Error("TEST_REDIS_URL must not be empty");
    handle = createRedisConnection(config);
    const deadline = Date.now() + 5000;
    while (handle.get().state() !== "up") {
        if (Date.now() > deadline) throw new Error("redis did not become ready");
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
});

after(async () => {
    if (handle) {
        for (const key of known) await handle.get().eval("return redis.call('DEL', KEYS[1])", 1, key);
        await handle.close();
    }
    await dataSource.destroy();
});

// Registra las claves que toca cada script para borrarlas por nombre al terminar (sin FLUSH ni SCAN).
function recording(connection: RedisConnection): Pick<RedisConnection, "eval" | "state"> {
    return {
        state: () => connection.state(),
        eval(script: string, numKeys: number, ...args: (string | number)[]) {
            for (const key of args.slice(0, numKeys)) known.add(String(key));
            return connection.eval(script, numKeys, ...args);
        },
    };
}

// Cada prueba reinicia las tablas pero no Redis: sin esto, las entradas de la anterior (mismo hogar fijo) darían HIT.
async function forgetKnownKeys(): Promise<void> {
    for (const key of known) await handle?.get().eval("return redis.call('DEL', KEYS[1])", 1, key);
    known.clear();
}

async function liveApp() {
    if (!handle) throw new Error("redis connection is not open");
    await forgetKnownKeys();
    const { repos } = await createPostgresBackend(dataSource);
    const layer = createCacheLayer({
        persistence: repos,
        config: loadCacheConfig({}),
        redis: recording(handle.get()),
        warn: () => undefined,
    });
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: fakeClock().now });
    const app = createApp({
        ...repos,
        ...dormantProjection(repos),
        expenseRepository: layer.repositories.expenseRepository,
        settlementRepository: layer.repositories.settlementRepository,
        expenseCategoryRepository: layer.repositories.expenseCategoryRepository,
        expenseParticipationRepository: layer.repositories.expenseParticipationRepository,
        budgetRepository: layer.repositories.budgetRepository,
        crossBalanceRepository: layer.repositories.crossBalanceRepository,
        groupMembershipRepository: layer.repositories.groupMembershipRepository,
        reportCache: layer.reportCache,
        unitOfWork: layer.unitOfWork,
        cacheOutcomes: layer.outcomes,
        computePool: new InlineComputePool(),
        requestLogging: false,
        auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
    });
    const server: Server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("no address");
    const baseURL = `http://127.0.0.1:${String(address.port)}`;
    const tokens = new Map<string, string>();
    for (const id of [DEMO_USER_ID, OTHER_USER_ID]) tokens.set(id, (await tokenService.sign(id)).accessToken);
    const call = async (method: string, path: string, who = DEMO_USER_ID, body?: unknown) => {
        const response = await fetch(`${baseURL}${path}`, {
            method,
            headers: {
                authorization: `Bearer ${tokens.get(who) ?? ""}`,
                ...(body === undefined ? {} : { "content-type": "application/json" }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        return {
            status: response.status,
            cache: response.headers.get("x-cache"),
            body: (text ? JSON.parse(text) : {}) as Record<string, unknown>,
        };
    };
    return {
        repos,
        layer,
        call,
        close: () =>
            new Promise<void>((resolve) => {
                server.close(() => {
                    resolve();
                });
                server.closeAllConnections();
            }),
    };
}

const report = (name: string) => `/api/v1/reportes/${name}?grupo=${DEMO_GROUP_ID}&mes=2026-11`;
const expenseBody = (cents: number, split: [string, number][]) => ({
    groupId: DEMO_GROUP_ID,
    categoryId: FIXTURE_CATEGORY_ID,
    description: "Compra",
    amountInCents: cents,
    date: "2026-11-05T12:00:00Z",
    split: split.map(([userId, amountInCents]) => ({ userId, amountInCents })),
});

void test("Redis real y Postgres: segunda lectura HIT y cada escritura invalida los reportes del hogar", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const api = await liveApp();
    try {
        const readBalance = async () => api.call("GET", report("balance"));
        assert.equal((await readBalance()).cache, "MISS");
        assert.equal((await readBalance()).cache, "HIT");

        const created = await api.call(
            "POST",
            "/api/v1/gastos",
            DEMO_USER_ID,
            expenseBody(1000, [
                [DEMO_USER_ID, 400],
                [OTHER_USER_ID, 600],
            ]),
        );
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const afterExpense = await readBalance();
        assert.equal(afterExpense.cache, "MISS");
        assert.equal((afterExpense.body.data as { period: { expensesInCents: number } }).period.expensesInCents, 1000);
        assert.equal((await readBalance()).cache, "HIT");

        const settled = await api.call("POST", "/api/v1/liquidaciones/saldar", OTHER_USER_ID, {
            groupId: DEMO_GROUP_ID,
            fromUserId: OTHER_USER_ID,
            toUserId: DEMO_USER_ID,
            amountInCents: 200,
        });
        assert.equal(settled.status, 201, JSON.stringify(settled.body));
        const afterSettlement = await readBalance();
        assert.equal(afterSettlement.cache, "MISS");
        const nets = (afterSettlement.body.data as { household: { members: { userId: string; netInCents: number }[] } })
            .household.members;
        assert.deepEqual(
            nets.map((member) => [member.userId, member.netInCents]),
            [
                [DEMO_USER_ID, 400],
                [OTHER_USER_ID, -400],
            ],
        );

        const budgetPath = report("gasto-vs-presupuesto");
        assert.equal((await api.call("GET", budgetPath)).cache, "MISS");
        assert.equal((await api.call("GET", budgetPath)).cache, "HIT");
        const budget = await api.call("POST", "/api/v1/presupuestos", DEMO_USER_ID, {
            groupId: DEMO_GROUP_ID,
            categoryId: FIXTURE_CATEGORY_ID,
            limitAmountInCents: 5000,
            periodStart: "2026-11-01T06:00:00.000Z",
            periodEnd: "2026-12-01T06:00:00.000Z",
        });
        assert.equal(budget.status, 201, JSON.stringify(budget.body));
        const afterBudget = await api.call("GET", budgetPath);
        assert.equal(afterBudget.cache, "MISS");
        assert.equal((afterBudget.body.data as { rows: unknown[] }).rows.length, 1);
    } finally {
        await api.close();
    }
});

void test("Redis real y Postgres: una transaccion que falla no deja el valor previo ni datos no confirmados en la cache", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const api = await liveApp();
    try {
        assert.equal((await api.call("GET", report("balance"))).cache, "MISS");
        assert.equal((await api.call("GET", report("balance"))).cache, "HIT");
        const rejected = await api.call(
            "POST",
            "/api/v1/gastos",
            DEMO_USER_ID,
            expenseBody(1000, [
                [DEMO_USER_ID, 500],
                [randomUUID(), 500],
            ]),
        );
        assert.ok(rejected.status >= 400 && rejected.status < 500, String(rejected.status));
        const after = await api.call("GET", report("balance"));
        assert.equal((after.body.data as { period: { expensesInCents: number } }).period.expensesInCents, 0);
        const stored = await api.repos.expenseRepository.search({ groupId: DEMO_GROUP_ID, page: 1, limit: 10 });
        assert.equal(stored.total, 0);
    } finally {
        await api.close();
    }
});

void test("Redis real y Postgres: la invalidacion dentro de una transaccion ocurre al cerrarla y la lectura posterior ve lo confirmado", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const api = await liveApp();
    try {
        const path = report("gasto-vs-presupuesto");
        await api.call("GET", path);
        assert.equal((await api.call("GET", path)).cache, "HIT");

        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        let reached!: () => void;
        const midway = new Promise<void>((resolve) => {
            reached = resolve;
        });
        const transaction = api.layer.unitOfWork.run(async () => {
            await api.layer.repositories.budgetRepository.save(
                Budget.create({
                    id: randomUUID(),
                    groupId: DEMO_GROUP_ID,
                    categoryId: FIXTURE_CATEGORY_ID,
                    limitAmountInCents: 700,
                    periodStart: new Date("2026-11-01T06:00:00Z"),
                    periodEnd: new Date("2026-12-01T06:00:00Z"),
                    createdBy: DEMO_USER_ID,
                }),
            );
            reached();
            await gate;
        });
        await midway;
        const during = await api.call("GET", path);
        assert.equal((during.body.data as { rows: unknown[] }).rows.length, 0);
        release();
        await transaction;
        const after = await api.call("GET", path);
        assert.equal(after.cache, "MISS");
        assert.equal((after.body.data as { rows: unknown[] }).rows.length, 1);
    } finally {
        await api.close();
    }
});

void test("Redis real: el payload cacheado de los reportes no contiene datos personales y toda clave lleva TTL", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const api = await liveApp();
    try {
        await api.call("GET", report("balance"));
        await api.call("GET", report("distribucion-gastos"));
        const reportKeys = [...known].filter((key) => key.includes(`:report:rep:${DEMO_GROUP_ID}:`));
        assert.ok(reportKeys.length >= 2, reportKeys.join(","));
        for (const key of reportKeys) {
            const raw = String(await handle?.get().eval("return redis.call('GET', KEYS[1])", 1, key));
            assert.doesNotMatch(raw, /netWorthInCents|assetsInCents|accounts|byAccount/);
            const ttl = Number(await handle?.get().eval("return redis.call('PTTL', KEYS[1])", 1, key));
            assert.ok(ttl > 0 && ttl <= 60_000, `${key} ttl ${String(ttl)}`);
        }
    } finally {
        await api.close();
    }
});

void test("Redis real y Postgres: la analitica es HIT en la segunda lectura y un gasto y una liquidacion la invalidan", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const api = await liveApp();
    try {
        const path = report("analitica");
        const read = () => api.call("GET", path);
        const total = (reply: { body: Record<string, unknown> }) =>
            (reply.body.data as { summary: { totalInCents: number } }).summary.totalInCents;
        assert.equal((await read()).cache, "MISS");
        assert.equal((await read()).cache, "HIT");

        const created = await api.call(
            "POST",
            "/api/v1/gastos",
            DEMO_USER_ID,
            expenseBody(1000, [
                [DEMO_USER_ID, 400],
                [OTHER_USER_ID, 600],
            ]),
        );
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const afterExpense = await read();
        assert.equal(afterExpense.cache, "MISS");
        assert.equal(total(afterExpense), 1000);
        assert.equal((await read()).cache, "HIT");

        const settled = await api.call("POST", "/api/v1/liquidaciones/saldar", OTHER_USER_ID, {
            groupId: DEMO_GROUP_ID,
            fromUserId: OTHER_USER_ID,
            toUserId: DEMO_USER_ID,
            amountInCents: 200,
        });
        assert.equal(settled.status, 201, JSON.stringify(settled.body));
        const afterSettlement = await read();
        assert.equal(afterSettlement.cache, "MISS");
        assert.deepEqual((afterSettlement.body.data as { debts: { edges: unknown[] } }).debts.edges, [
            { debtorId: OTHER_USER_ID, creditorId: DEMO_USER_ID, amountInCents: 400 },
        ]);

        const keys = [...known].filter((key) => key.includes(`:report:rep:${DEMO_GROUP_ID}:`));
        for (const key of keys) {
            const raw = String(await handle?.get().eval("return redis.call('GET', KEYS[1])", 1, key));
            assert.doesNotMatch(raw, /netWorthInCents|assetsInCents|accounts|byAccount/);
        }
    } finally {
        await api.close();
    }
});
