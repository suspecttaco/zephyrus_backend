import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
    createRedisConnection,
    reconnectDelay,
    type RedisClientLike,
    type RedisConnectionDeps,
} from "../src/infrastructure/connections/redis-connection.js";

type RedisOptions = Parameters<NonNullable<RedisConnectionDeps["createClient"]>>[1];

const SENTINEL = "SECRETSENTINEL";
const URL_WITH_SECRET = `redis://user:${SENTINEL}@cache.internal:6379`;
const CONFIG = { enabled: true, url: URL_WITH_SECRET, connectTimeoutMs: 1000, commandTimeoutMs: 50 } as const;

class FakeClient extends EventEmitter implements RedisClientLike {
    status = "wait";
    calls = { connect: 0, ping: 0, quit: 0, disconnect: 0, eval: 0 };
    connectResult: () => Promise<void> = () => Promise.resolve();
    pingResult: () => Promise<string> = () => Promise.resolve("PONG");
    evalResult: () => Promise<unknown> = () => Promise.resolve([1, 1000]);
    quitResult: () => Promise<unknown> = () => Promise.resolve("OK");
    options: RedisOptions | undefined;

    connect(): Promise<void> {
        this.calls.connect += 1;
        return this.connectResult();
    }
    ping(): Promise<string> {
        this.calls.ping += 1;
        return this.pingResult();
    }
    eval(): Promise<unknown> {
        this.calls.eval += 1;
        return this.evalResult();
    }
    quit(): Promise<unknown> {
        this.calls.quit += 1;
        return this.quitResult();
    }
    disconnect(): void {
        this.calls.disconnect += 1;
        this.status = "end";
    }
    becomeReady(): void {
        this.status = "ready";
        this.emit("ready");
    }
    fail(code = "ECONNREFUSED"): void {
        this.status = "reconnecting";
        this.emit("error", Object.assign(new Error(`connect ${URL_WITH_SECRET} failed`), { code }));
    }
}

function entryOf(line: string | undefined): Record<string, unknown> {
    const { at: _at, ...rest } = JSON.parse(line ?? "{}") as Record<string, unknown>;
    return rest;
}

function setup() {
    const client = new FakeClient();
    const warnings: string[] = [];
    const handle = createRedisConnection(CONFIG, {
        createClient: (_url, options) => {
            client.options = options;
            return client;
        },
        warn: (message) => {
            warnings.push(message);
        },
    });
    return { client, warnings, handle };
}

void test("el cliente se crea con las opciones de tolerancia y el backoff exponencial acotado", () => {
    const { client, handle } = setup();
    handle.get();
    const options = client.options;
    assert.ok(options);
    assert.equal(options.lazyConnect, true);
    assert.equal(options.enableOfflineQueue, false);
    assert.equal(options.maxRetriesPerRequest, 0);
    assert.equal(options.connectTimeout, 1000);
    assert.equal(options.commandTimeout, 50);
    const strategy = options.retryStrategy;
    assert.ok(strategy);
    assert.deepEqual(
        [1, 2, 3, 4, 5, 6, 7].map((attempt) => strategy(attempt)),
        [200, 400, 800, 1600, 3200, 5000, 5000],
    );
    assert.equal(reconnectDelay(50), 5000);
});

void test("get lanza connect sin esperarlo y un connect rechazado no deja rechazos sin capturar", async () => {
    const { client, handle } = setup();
    client.connectResult = () => Promise.reject(new Error("refused"));
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => {
        unhandled.push(reason);
    };
    process.on("unhandledRejection", listener);
    try {
        handle.get();
        assert.equal(client.calls.connect, 1);
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.deepEqual(unhandled, []);
    } finally {
        process.off("unhandledRejection", listener);
    }
});

void test("un evento error no tumba el proceso porque siempre hay oyente", () => {
    const { client, handle } = setup();
    handle.get();
    assert.ok(client.listenerCount("error") > 0);
    assert.doesNotThrow(() => {
        client.fail();
    });
});

void test("ping rechaza sin enviar comandos mientras el cliente no está listo", async () => {
    const { client, handle } = setup();
    const connection = handle.get();
    await assert.rejects(connection.ping(), /not ready/);
    assert.equal(client.calls.ping, 0);
});

void test("ping resuelve con el cliente listo y rechaza por tiempo agotado si no contesta", async () => {
    const { client, handle } = setup();
    const connection = handle.get();
    client.becomeReady();
    await connection.ping();
    assert.equal(client.calls.ping, 1);
    client.pingResult = () => new Promise<string>(() => undefined);
    await assert.rejects(connection.ping(), /timed out/);
    client.pingResult = () => Promise.resolve("NOPE");
    await assert.rejects(connection.ping(), /unexpected/);
});

void test("state refleja si el cliente está listo", () => {
    const { client, handle } = setup();
    const connection = handle.get();
    assert.equal(connection.state(), "down");
    client.becomeReady();
    assert.equal(connection.state(), "up");
    client.fail();
    assert.equal(connection.state(), "down");
});

void test("la caída y la recuperación se avisan una sola vez y sin datos de la URL", () => {
    const { client, warnings, handle } = setup();
    handle.get();
    for (let i = 0; i < 5; i += 1) client.fail();
    assert.equal(warnings.length, 1);
    assert.deepEqual(entryOf(warnings[0]), { level: "warn", event: "redis_unavailable", code: "ECONNREFUSED" });
    client.becomeReady();
    assert.equal(warnings.length, 2);
    assert.deepEqual(entryOf(warnings[1]), { level: "info", event: "redis_recovered" });
    client.becomeReady();
    assert.equal(warnings.length, 2);
    for (const line of warnings) {
        assert.ok(!line.includes(SENTINEL));
        assert.ok(!line.includes("cache.internal"));
    }
});

void test("close con el cliente listo envía QUIT y cae a disconnect si falla o expira", async () => {
    const ok = setup();
    ok.client.becomeReady();
    await ok.handle.get().close();
    assert.deepEqual([ok.client.calls.quit, ok.client.calls.disconnect], [1, 0]);

    const rejected = setup();
    rejected.client.becomeReady();
    rejected.client.quitResult = () => Promise.reject(new Error("closed"));
    await rejected.handle.get().close();
    assert.deepEqual([rejected.client.calls.quit, rejected.client.calls.disconnect], [1, 1]);
});

void test("tras close el estado es down aunque el socket aún figure listo", async () => {
    const { client, handle } = setup();
    const connection = handle.get();
    client.becomeReady();
    await connection.close();
    assert.equal(client.status, "ready");
    assert.equal(connection.state(), "down");
});

void test("close sin cliente listo llama a disconnect directamente y es idempotente", async () => {
    const { client, handle } = setup();
    const connection = handle.get();
    client.fail();
    await Promise.all([connection.close(), connection.close()]);
    await connection.close();
    assert.deepEqual([client.calls.quit, client.calls.disconnect], [0, 1]);
});

void test("tras close no se emiten avisos aunque lleguen eventos tardíos", async () => {
    const { client, warnings, handle } = setup();
    handle.get();
    await handle.close();
    client.emit("close");
    client.emit("end");
    assert.deepEqual(warnings, []);
});

void test("eval rechaza sin enviar comandos mientras el cliente no está listo", async () => {
    const { client, handle } = setup();
    const connection = handle.get();
    await assert.rejects(connection.eval("return 1", 0), /not ready/);
    assert.equal(client.calls.eval, 0);
});

void test("eval devuelve la respuesta con el cliente listo y rechaza por tiempo agotado si no contesta", async () => {
    const { client, handle } = setup();
    const connection = handle.get();
    client.becomeReady();
    assert.deepEqual(await connection.eval("return 1", 0), [1, 1000]);
    client.evalResult = () => new Promise<unknown>(() => undefined);
    await assert.rejects(connection.eval("return 1", 0), /timed out/);
});
