import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { runQueueCli } from "../src/infrastructure/queue/cli/queue-cli.js";

async function run(argv: string[], env: NodeJS.ProcessEnv = {}) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runQueueCli(argv, env, {
        out: (line) => out.push(line),
        err: (line) => err.push(line),
    });
    return { code, out, err };
}

const USAGE = "usage: queue:dlq -- list [--with-data] | retry <id> | discard <id> | stats";

void describe("queue:dlq: validacion de argumentos", () => {
    for (const argv of [
        [],
        ["unknown"],
        ["list", "extra"],
        ["stats", "extra"],
        ["retry"],
        ["discard"],
        ["retry", "a", "b"],
        ["retry", "a", "--with-data"],
        ["stats", "--with-data"],
        ["list", "--verbose"],
    ]) {
        void test(`R8: ${JSON.stringify(argv)} imprime el uso y sale con 1`, async () => {
            const result = await run(argv, { REDIS_URL: "redis://localhost:6379" });
            assert.equal(result.code, 1);
            assert.deepEqual(result.err, [USAGE]);
            assert.deepEqual(result.out, []);
        });
    }
});

void describe("queue:dlq: configuracion", () => {
    void test("R8: una REDIS_URL invalida sale con 1 y nombra el prefijo del comando", async () => {
        const result = await run(["stats"], { REDIS_URL: "http://not-redis" });
        assert.equal(result.code, 1);
        assert.equal(result.err.length, 1);
        assert.match(result.err[0], /^queue:dlq: /);
        assert.deepEqual(result.out, []);
    });

    void test("R8: una variable de cola invalida sale con 1 sin tocar Redis", async () => {
        const result = await run(["list"], { REDIS_URL: "redis://localhost:6379", QUEUE_NAME: "NOT VALID" });
        assert.equal(result.code, 1);
        assert.match(result.err[0], /^queue:dlq: .*QUEUE_NAME/);
    });

    void test("R8: sin Redis el driver resuelve memory y el comando se niega con 1", async () => {
        const result = await run(["stats"], {});
        assert.equal(result.code, 1);
        assert.match(result.err[0], /resolves to memory/);
        assert.match(result.err[0], /REDIS_URL/);
    });

    void test("R8: QUEUE_DRIVER=memory explicito con Redis configurado tambien se niega", async () => {
        const result = await run(["list", "--with-data"], {
            REDIS_URL: "redis://localhost:6379",
            QUEUE_DRIVER: "memory",
        });
        assert.equal(result.code, 1);
        assert.match(result.err[0], /resolves to memory/);
    });
});

void describe("queue:dlq: Redis inalcanzable", () => {
    void test("R8: un fallo de conexion sale con 1, informa en stderr y no escribe en stdout", async () => {
        const result = await run(["stats"], {
            REDIS_URL: "redis://127.0.0.1:1",
            REDIS_CONNECT_TIMEOUT_MS: "100",
            REDIS_COMMAND_TIMEOUT_MS: "50",
        });
        assert.equal(result.code, 1);
        assert.match(result.err[0], /^queue:dlq: /);
        assert.deepEqual(result.out, []);
    });
});
