import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";
import { Redis } from "ioredis";
import { loadRedisConfig } from "../../src/infrastructure/connections/redis-config.js";
import { createRedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { Singleton } from "../../src/infrastructure/connections/singleton.js";
import { createApp } from "../../src/presentation/app.js";
import { createMemoryRepositories, readJson } from "../helpers.js";
import { defaultAuthDependencies } from "../support/app-auth-defaults.js";
import { serve } from "../support/auth-support.js";
import type { RunningApp } from "../support/auth-support.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";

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

let skip: string | false = false;
let handle: Singleton<RedisConnection>;
let running: RunningApp | undefined;

async function untilUp(connection: RedisConnection): Promise<void> {
    const deadline = Date.now() + 5000;
    while (connection.state() !== "up") {
        if (Date.now() > deadline) throw new Error("redis did not become ready");
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
}

before(async () => {
    if (!(await reachable(REDIS_URL))) {
        skip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[redis.itest] ${skip}`);
        return;
    }
    const config = loadRedisConfig({ REDIS_URL });
    if (!config.enabled) throw new Error("TEST_REDIS_URL must not be empty");
    handle = createRedisConnection(config);
});

after(async () => {
    await running?.close();
    if (!skip) await handle.close();
});

void test("ping contra Redis real resuelve y el estado pasa a up", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const connection = handle.get();
    await untilUp(connection);
    await connection.ping();
    assert.equal(connection.state(), "up");
});

void test("la salud de una app real reporta redis up", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const connection = handle.get();
    await untilUp(connection);
    const repos = createMemoryRepositories();
    const app = createApp({
        computePool: new InlineComputePool(),
        ...repos,
        auth: defaultAuthDependencies(repos.userRepository),
        requestLogging: false,
        health: { redis: () => connection.ping() },
    });
    running = await serve(app);
    const response = await fetch(`${running.baseURL}/api/v1/health`);
    assert.equal(response.status, 200);
    assert.deepEqual((await readJson(response)).services, {
        database: "disabled",
        redis: "up",
        cache: "disabled",
        queue: "disabled",
        compute: "disabled",
    });
});

void test("close termina la conexión y get falla después", async (t) => {
    if (skip) {
        t.skip(skip);
        return;
    }
    const probe = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 0 });
    try {
        await probe.connect();
        assert.equal(await probe.ping(), "PONG");
    } finally {
        await probe.quit();
    }
    const config = loadRedisConfig({ REDIS_URL });
    if (!config.enabled) throw new Error("TEST_REDIS_URL must not be empty");
    const own = createRedisConnection(config);
    const connection = own.get();
    await untilUp(connection);
    await own.close();
    assert.equal(connection.state(), "down");
    assert.throws(() => own.get(), /redis singleton is closed/);
});
