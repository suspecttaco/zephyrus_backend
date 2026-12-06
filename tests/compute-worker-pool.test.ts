import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { ComputeConfig } from "../src/infrastructure/compute/compute-config.js";
import { WorkerPoolComputePool } from "../src/infrastructure/compute/worker-pool-compute-pool.js";
import { ComputeTimeoutError, ComputeUnavailableError } from "../src/domain/errors.js";
import { defineComputePoolContract, SECRET_MESSAGE } from "./contracts/compute-pool-contract.js";

const BASE: ComputeConfig = {
    driver: "workerpool",
    minWorkers: 0,
    maxWorkers: 2,
    queueMax: 10,
    taskTimeoutMs: 30_000,
    shutdownTimeoutMs: 1000,
};

const crashingWorker = new URL("./support/crashing-worker.ts", import.meta.url);

function create(overrides: Partial<ComputeConfig> = {}, workerFile?: URL): WorkerPoolComputePool {
    return new WorkerPoolComputePool({ ...BASE, ...overrides }, workerFile);
}

async function until(condition: () => boolean, label: string): Promise<void> {
    const deadline = Date.now() + 5000;
    while (!condition()) {
        if (Date.now() > deadline) assert.fail(`timed out waiting for ${label}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

const burnFor = (ms: number) => ({ iterations: ms * 50_000 });

defineComputePoolContract("workerpool", "workerpool", () => create());

void describe("WorkerPoolComputePool", () => {
    void test("R4/R10: la tarea corre en un hilo distinto del principal", async () => {
        const pool = create();
        after(() => pool.close());
        const { threadId } = await pool.run("diagnostic.thread-id", {});
        assert.notEqual(threadId, 0);
    });

    void test("R3/R4: el pool respeta mínimo y máximo con stats()", async () => {
        const pool = create({ minWorkers: 1, maxWorkers: 2, queueMax: 5 });
        after(() => pool.close());
        assert.equal(pool.stats().totalWorkers, 1);
        const running = [1, 2, 3, 4].map(() => pool.run("diagnostic.cpu-burn", burnFor(300)));
        await until(() => pool.stats().activeTasks === 2, "dos tareas activas");
        const busy = pool.stats();
        assert.equal(busy.totalWorkers, 2);
        assert.equal(busy.busyWorkers, 2);
        assert.equal(busy.pendingTasks, 2);
        await Promise.all(running);
        assert.ok(pool.stats().totalWorkers <= 2);
    });

    void test("R5: el tiempo límite rechaza con ComputeTimeoutError, termina el hilo y el pool sigue sirviendo", async () => {
        const pool = create({ maxWorkers: 1 });
        after(() => pool.close());
        const started = Date.now();
        await assert.rejects(
            pool.run("diagnostic.cpu-burn", { iterations: 5_000_000_000 }, { timeoutMs: 200 }),
            (error: unknown) => {
                assert.ok(error instanceof ComputeTimeoutError);
                assert.equal(error.message, "compute task timed out");
                return true;
            },
        );
        assert.ok(Date.now() - started < 3000);
        assert.deepEqual(await pool.run("diagnostic.echo", { value: "ok" }), { value: "ok" });
        assert.ok(pool.stats().totalWorkers <= 1);
    });

    void test("R5: el tiempo por llamada queda acotado por COMPUTE_TASK_TIMEOUT_MS", async () => {
        const pool = create({ maxWorkers: 1, taskTimeoutMs: 150 });
        after(() => pool.close());
        await assert.rejects(
            pool.run("diagnostic.cpu-burn", { iterations: 5_000_000_000 }, { timeoutMs: 600_000 }),
            ComputeTimeoutError,
        );
    });

    void test("R6: con max 1 y cola 1 la tercera tarea se rechaza al instante y los contadores vuelven a cero", async () => {
        const pool = create({ maxWorkers: 1, queueMax: 1 });
        after(() => pool.close());
        let firstSettled = false;
        const first = pool.run("diagnostic.cpu-burn", burnFor(300)).finally(() => {
            firstSettled = true;
        });
        const second = pool.run("diagnostic.cpu-burn", burnFor(10));
        await assert.rejects(pool.run("diagnostic.echo", { value: 1 }), (error: unknown) => {
            assert.ok(error instanceof ComputeUnavailableError);
            assert.equal(error.reason, "saturated");
            return true;
        });
        assert.equal(firstSettled, false, "la tercera tarea se rechazó sin esperar a la primera");
        await Promise.all([first, second]);
        await until(() => pool.stats().activeTasks === 0 && pool.stats().pendingTasks === 0, "contadores en cero");
        assert.deepEqual(await pool.run("diagnostic.echo", { value: 2 }), { value: 2 });
    });

    void test("R6: con COMPUTE_QUEUE_MAX=0 la tarea sin hilo libre se rechaza", async () => {
        const pool = create({ maxWorkers: 1, queueMax: 0 });
        after(() => pool.close());
        const first = pool.run("diagnostic.cpu-burn", burnFor(200));
        await assert.rejects(pool.run("diagnostic.echo", { value: 1 }), (error: unknown) => {
            assert.ok(error instanceof ComputeUnavailableError);
            assert.equal(error.reason, "saturated");
            return true;
        });
        await first;
    });

    void test("R7: el error de la tarea no filtra mensaje, pila ni rutas, y el original queda en cause", async () => {
        const pool = create();
        after(() => pool.close());
        await assert.rejects(pool.run("diagnostic.fail", { message: SECRET_MESSAGE }), (error: unknown) => {
            assert.ok(error instanceof Error);
            const visible = `${error.message}${JSON.stringify(error)}${error.name}`;
            for (const forbidden of ["SECRETSENTINEL", "/", ".ts", "at "]) {
                assert.ok(!visible.includes(forbidden), forbidden);
            }
            assert.ok(error.cause instanceof Error);
            assert.match(error.cause.message, /SECRETSENTINEL/);
            return true;
        });
    });

    void test("R7: un hilo que muere produce ComputeUnavailableError crashed y el pool sigue sirviendo", async () => {
        const pool = create({ maxWorkers: 1 }, crashingWorker);
        after(() => pool.close());
        await assert.rejects(pool.run("diagnostic.echo", { value: 1 }), (error: unknown) => {
            assert.ok(error instanceof ComputeUnavailableError);
            assert.equal(error.reason, "crashed");
            assert.ok(!error.message.includes("exitCode"));
            return true;
        });
        assert.deepEqual(await pool.run("diagnostic.cpu-burn", { iterations: 1 }), { checksum: 0 });
    });

    void test("R8: close espera a una tarea activa corta, cancela la cola y rechaza run posterior al instante", async () => {
        const pool = create({ maxWorkers: 1, queueMax: 1, shutdownTimeoutMs: 3000 });
        const active = pool.run("diagnostic.cpu-burn", burnFor(200));
        await until(() => pool.stats().activeTasks === 1, "tarea activa");
        const queued = pool.run("diagnostic.echo", { value: 1 });
        const queuedOutcome = assert.rejects(queued, ComputeUnavailableError);
        const closing = pool.close();
        await assert.rejects(pool.run("diagnostic.echo", { value: 1 }), ComputeUnavailableError);
        await closing;
        assert.equal(typeof (await active).checksum, "number");
        await queuedOutcome;
        await pool.close();
        assert.equal(pool.stats().totalWorkers, 0);
    });

    void test("R8: con una tarea larga close fuerza el cierre dentro del plazo y rechaza la tarea con closed", async () => {
        const pool = create({ maxWorkers: 1, shutdownTimeoutMs: 500 });
        const long = pool.run("diagnostic.cpu-burn", { iterations: 5_000_000_000 });
        const outcome = assert.rejects(long, (error: unknown) => {
            assert.ok(error instanceof ComputeUnavailableError);
            assert.equal(error.reason, "closed");
            return true;
        });
        await until(() => pool.stats().activeTasks === 1, "tarea activa");
        const started = Date.now();
        await pool.close();
        assert.ok(Date.now() - started < 3000, `close tardó ${String(Date.now() - started)} ms`);
        await outcome;
        assert.equal(pool.stats().totalWorkers, 0);
    });

    void test("R8: tras close no quedan hilos ni puertos residuales", async () => {
        const baseline = process.getActiveResourcesInfo().filter((name) => name === "MessagePort").length;
        const pool = create({ minWorkers: 2 });
        await pool.run("diagnostic.echo", { value: 1 });
        await pool.close();
        await until(
            () => process.getActiveResourcesInfo().filter((name) => name === "MessagePort").length <= baseline,
            "MessagePort residual",
        );
        assert.equal(pool.stats().totalWorkers, 0);
    });
});
