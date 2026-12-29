import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import type { Persistence } from "../src/infrastructure/persistence.js";
import type { createQueueRuntime, QueueRuntime } from "../src/infrastructure/queue/create-queue-runtime.js";
import { runDataPurgeCli } from "../src/infrastructure/retention/cli/purge-cli.js";

const NOW = new Date("2027-01-01T00:00:00.000Z");
const ENV = { PERSISTENCE_DRIVER: "postgres", DATABASE_URL: "postgres://u:p@127.0.0.1:1/x" };

async function harness(options: { failOpen?: boolean; failDelete?: boolean } = {}) {
    const repos = createMemoryRepositories();
    await repos.expenseRequestRepository.save({
        userId: "11111111-1111-4111-8111-111111111111",
        key: "vieja",
        fingerprint: "x",
        expenseId: "22222222-2222-4222-8222-222222222222",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    const out: string[] = [];
    const err: string[] = [];
    const closed: string[] = [];
    const opened: string[] = [];
    const down = () => Promise.reject(new Error("queue down"));
    const deps = {
        now: () => NOW,
        createPersistence: () => {
            opened.push("persistence");
            if (options.failOpen) return Promise.reject(new Error("connection refused"));
            const retention = repos.dataRetentionRepository;
            if (options.failDelete) retention.delete = down;
            return Promise.resolve({
                ...repos,
                ping: () => Promise.resolve(),
                poolStats: () => null,
                close: () => {
                    closed.push("persistence");
                    return Promise.resolve();
                },
            } as Persistence);
        },
        createQueueRuntime: ((): QueueRuntime => {
            opened.push("queue");
            return {
                queue: {
                    deadLetters: () => Promise.resolve([]),
                    discardDeadLetter: () => Promise.resolve(false),
                    purgeDeadLetters: () => Promise.resolve(0),
                } as unknown as QueueRuntime["queue"],
                createWorker: () => {
                    throw new Error("the purge never starts a worker");
                },
                close: () => {
                    closed.push("queue");
                    return Promise.resolve();
                },
            };
        }) as typeof createQueueRuntime,
    };
    const io = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
    const kept = async (): Promise<boolean> =>
        (await repos.expenseRequestRepository.find("11111111-1111-4111-8111-111111111111", "vieja")) !== null;
    return { out, err, closed, opened, deps, io, kept };
}

const parsed = (lines: string[]): Record<string, unknown>[] =>
    lines.map((line) => JSON.parse(line) as Record<string, unknown>);

void test("N99 R17: --dry-run informa cuántas filas borraría y no borra nada", async () => {
    const { out, err, closed, deps, io, kept } = await harness();
    assert.equal(await runDataPurgeCli(["--dry-run"], ENV, io, deps), 0);

    const [line] = parsed(out);
    assert.equal(line.dryRun, true);
    assert.equal((line.wouldDelete as Record<string, number>).expense_requests, 1);
    assert.equal("deleted" in line, false);
    assert.equal("tables" in line, true);
    assert.equal(await kept(), true);
    assert.deepEqual(err, []);
    assert.deepEqual(closed, ["persistence"]);
});

void test("N99 R17: un --dry-run que npm se queda (sin --) sigue siendo un simulacro", async () => {
    for (const name of ["npm_config_dry_run", "npm_config_dryrun", "npm_config_dry"]) {
        const { out, deps, io, kept } = await harness();
        assert.equal(await runDataPurgeCli([], { ...ENV, [name]: "true" }, io, deps), 0);
        assert.equal(parsed(out)[0].dryRun, true, name);
        assert.equal(await kept(), true, name);
    }
    for (const value of ["", "false"]) {
        const { deps, io, kept } = await harness();
        assert.equal(await runDataPurgeCli([], { ...ENV, npm_config_dry_run: value }, io, deps), 0);
        assert.equal(await kept(), false);
    }
});

void test("N99 R17: sin argumentos hace una pasada y cierra", async () => {
    const { out, deps, io, kept } = await harness();
    assert.equal(await runDataPurgeCli([], ENV, io, deps), 0);

    const [line] = parsed(out);
    assert.equal(line.command, "data:purge");
    assert.equal((line.deleted as Record<string, number>).expense_requests, 1);
    assert.equal("dead_letters" in (line.deleted as object), false);
    assert.equal(await kept(), false);
});

void test("N99 R17: con Redis incluye la cola muerta y la cierra", async () => {
    const { out, closed, deps, io } = await harness();
    assert.equal(await runDataPurgeCli([], { ...ENV, REDIS_URL: "redis://127.0.0.1:1" }, io, deps), 0);

    assert.equal((parsed(out)[0].deleted as Record<string, number>).dead_letters, 0);
    assert.deepEqual(closed, ["queue", "persistence"]);
});

void test("N99 R17: un argumento desconocido o la persistencia en memoria no abren ni borran nada", async () => {
    for (const [argv, env] of [
        [["--dryrun"], ENV],
        [["--dry-run", "--all"], ENV],
        [[], { PERSISTENCE_DRIVER: "memory" }],
    ] as const) {
        const { out, err, opened, deps, io, kept } = await harness();
        assert.equal(await runDataPurgeCli([...argv], env, io, deps), 1);
        assert.deepEqual(out, []);
        assert.equal(err.length, 1);
        assert.deepEqual(opened, []);
        assert.equal(await kept(), true);
    }
});

void test("N99 R17: un fallo al abrir o en una categoría termina con código 1", async () => {
    const closedDb = await harness({ failOpen: true });
    assert.equal(await runDataPurgeCli([], ENV, closedDb.io, closedDb.deps), 1);
    assert.match(closedDb.err[0], /^data:purge: /);

    const broken = await harness({ failDelete: true });
    assert.equal(await runDataPurgeCli([], ENV, broken.io, broken.deps), 1);
    assert.equal((parsed(broken.out)[0].failed as string[]).length, 4);
});
