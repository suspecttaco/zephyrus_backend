import { connect } from "node:net";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { DataSource } from "typeorm";
import { loadCacheConfig } from "../../src/infrastructure/cache/cache-config.js";
import { createCacheLayer } from "../../src/infrastructure/cache/index.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { loadRedisConfig } from "../../src/infrastructure/connections/redis-config.js";
import { createRedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { Singleton } from "../../src/infrastructure/connections/singleton.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import type { AppDependencies } from "../../src/presentation/app.js";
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
        console.warn(`[group-view-cache.itest] ${skip}`);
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

async function liveApp(
    options: {
        redis?: Pick<RedisConnection, "eval" | "state">;
        ttlSeconds?: string;
        eventSinks?: AppDependencies["eventSinks"];
    } = {},
) {
    if (!handle) throw new Error("redis connection is not open");
    await forgetKnownKeys();
    const { repos } = await createPostgresBackend(dataSource);
    const layer = createCacheLayer({
        persistence: repos,
        config: loadCacheConfig({ CACHE_TTL_LIST_SECONDS: options.ttlSeconds ?? "60" }),
        redis: options.redis ?? recording(handle.get()),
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
        loanRepository: layer.repositories.loanRepository,
        reportCache: layer.reportCache,
        groupViewCache: layer.groupViewCache,
        ...(options.eventSinks ? { eventSinks: options.eventSinks } : {}),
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

const view = (name: string) => `/api/v1/grupos/${DEMO_GROUP_ID}/${name}${name === "libreta" ? "?limit=100" : ""}`;
const VIEWS = ["balance", "balances", "deudas", "libreta"] as const;
const expenseBody = (cents: number, split: [string, number][]) => ({
    groupId: DEMO_GROUP_ID,
    categoryId: FIXTURE_CATEGORY_ID,
    description: "Compra",
    amountInCents: cents,
    date: "2026-11-05T12:00:00Z",
    split: split.map(([userId, amountInCents]) => ({ userId, amountInCents })),
});
const caches = async (api: Awaited<ReturnType<typeof liveApp>>): Promise<(string | null)[]> => {
    const out: (string | null)[] = [];
    for (const name of VIEWS) out.push((await api.call("GET", view(name))).cache);
    return out;
};

void test("Redis real y Postgres: las cuatro vistas hacen MISS, HIT y de nuevo MISS tras un gasto, un prestamo y un abono", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const api = await liveApp();
    try {
        assert.deepEqual(await caches(api), ["MISS", "MISS", "MISS", "MISS"]);
        assert.deepEqual(await caches(api), ["HIT", "HIT", "HIT", "HIT"]);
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
        assert.deepEqual(await caches(api), ["MISS", "MISS", "MISS", "MISS"]);
        const balance = await api.call("GET", view("balance"));
        assert.deepEqual(balance.body.data, [
            { debtorId: OTHER_USER_ID, creditorId: DEMO_USER_ID, amountInCents: 600 },
        ]);
        assert.deepEqual(await caches(api), ["HIT", "HIT", "HIT", "HIT"]);

        const loan = await api.call("POST", "/api/v1/prestamos", DEMO_USER_ID, {
            groupId: DEMO_GROUP_ID,
            lenderId: DEMO_USER_ID,
            borrowerId: OTHER_USER_ID,
            amountInCents: 500,
            description: "Prestamo",
        });
        assert.equal(loan.status, 201, JSON.stringify(loan.body));
        assert.deepEqual(await caches(api), ["MISS", "MISS", "MISS", "MISS"]);
        const ledger = await api.call("GET", view("libreta"));
        assert.equal((ledger.body.data as unknown[]).length, 2);
        const payment = await api.call("POST", `/api/v1/prestamos/${String(loan.body.id)}/abonos`, OTHER_USER_ID, {
            amountInCents: 200,
        });
        assert.equal(payment.status, 201, JSON.stringify(payment.body));
        assert.deepEqual(await caches(api), ["MISS", "MISS", "MISS", "MISS"]);
    } finally {
        await api.close();
    }
});

void test("Redis real: el TTL de las vistas vence y la lectura siguiente vuelve a calcular", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const api = await liveApp({ ttlSeconds: "1" });
    try {
        assert.equal((await api.call("GET", view("balance"))).cache, "MISS");
        assert.equal((await api.call("GET", view("balance"))).cache, "HIT");
        await new Promise((resolve) => setTimeout(resolve, 1300));
        assert.equal((await api.call("GET", view("balance"))).cache, "MISS");
    } finally {
        await api.close();
    }
});

void test("Redis real y Postgres: una transaccion que revierte no deja datos sin confirmar en las vistas", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    let fail = false;
    const api = await liveApp({
        eventSinks: [{ onRecorded: () => (fail ? Promise.reject(new Error("sink roto")) : Promise.resolve()) }],
    });
    try {
        await caches(api);
        fail = true;
        const original = console.error;
        console.error = () => undefined;
        try {
            const rejected = await api.call(
                "POST",
                "/api/v1/gastos",
                DEMO_USER_ID,
                expenseBody(1000, [[DEMO_USER_ID, 1000]]),
            );
            assert.equal(rejected.status, 500);
        } finally {
            console.error = original;
            fail = false;
        }
        const ledger = await api.call("GET", view("libreta"));
        assert.deepEqual(ledger.body.data, []);
        assert.equal(
            (await api.repos.expenseRepository.search({ groupId: DEMO_GROUP_ID, page: 1, limit: 10 })).total,
            0,
        );
    } finally {
        await api.close();
    }
});

void test("Redis caido o que falla: las vistas responden 200 con datos de PostgreSQL", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const broken: Pick<RedisConnection, "eval" | "state"> = {
        state: () => "up",
        eval: () => Promise.reject(new Error("redis caido")),
    };
    const api = await liveApp({ redis: broken });
    try {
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
        for (const name of VIEWS) {
            const reply = await api.call("GET", view(name));
            assert.equal(reply.status, 200, name);
        }
        const nets = await api.call("GET", view("balances"));
        assert.deepEqual(
            (nets.body.data as { userId: string; netInCents: number }[])
                .map((entry) => entry.netInCents)
                .sort((a, b) => a - b),
            [-600, 600],
        );
    } finally {
        await api.close();
    }
});

void test("Redis real: ninguna clave de vista contiene correos, IP ni ids de usuario y todas tienen TTL", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const api = await liveApp();
    try {
        await caches(api);
        const keys = [...known].filter((key) => key.includes(":view:"));
        assert.equal(keys.length, VIEWS.length);
        for (const key of keys) {
            assert.doesNotMatch(key, new RegExp(`@|127\\.0\\.0\\.1|${DEMO_USER_ID}|${OTHER_USER_ID}`));
            const ttl = await handle?.get().eval("return redis.call('PTTL', KEYS[1])", 1, key);
            assert.ok(Number(ttl) > 0, key);
        }
    } finally {
        await api.close();
    }
});
