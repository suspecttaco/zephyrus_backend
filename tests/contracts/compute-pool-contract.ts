import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { ComputeDriver, ComputePool } from "../../src/application/compute-pool.js";
import { ComputeTaskError, ComputeUnavailableError } from "../../src/domain/errors.js";

type UntypedRun = (task: string, payload: unknown) => Promise<unknown>;

export const SECRET_MESSAGE = "SECRETSENTINEL /srv/app/secret.ts";

export function defineComputePoolContract(label: string, driver: ComputeDriver, create: () => ComputePool): void {
    void describe(`contrato ComputePool: ${label}`, () => {
        const pool = create();
        after(() => pool.close());

        void test("R1/R9: expone el driver y los contadores en cero en reposo", () => {
            assert.equal(pool.driver, driver);
            const stats = pool.stats();
            assert.equal(stats.driver, driver);
            assert.equal(stats.activeTasks, 0);
            assert.equal(stats.pendingTasks, 0);
        });

        void test("R1/R2: run devuelve el resultado de la tarea", async () => {
            assert.deepEqual(await pool.run("diagnostic.echo", { value: { a: [1, "x", null] } }), {
                value: { a: [1, "x", null] },
            });
            assert.deepEqual(await pool.run("diagnostic.cpu-burn", { iterations: 1000 }), { checksum: 691_508_967 });
        });

        void test("R7: una tarea desconocida falla con ComputeUnavailableError unknown-task", async () => {
            const run = pool.run.bind(pool) as unknown as UntypedRun;
            await assert.rejects(run("nope", {}), (error: unknown) => {
                assert.ok(error instanceof ComputeUnavailableError);
                assert.equal(error.reason, "unknown-task");
                return true;
            });
        });

        void test("R7: una tarea que lanza produce ComputeTaskError sin detalle en el mensaje", async () => {
            await assert.rejects(pool.run("diagnostic.fail", { message: SECRET_MESSAGE }), (error: unknown) => {
                assert.ok(error instanceof ComputeTaskError);
                assert.equal(error.message, "compute task failed");
                assert.ok(!JSON.stringify(error).includes("SECRETSENTINEL"));
                assert.ok(error.cause instanceof Error);
                return true;
            });
        });
    });

    void describe(`contrato ComputePool (cierre): ${label}`, () => {
        void test("R8/R9: close es idempotente y run posterior falla al instante con closed", async () => {
            const pool = create();
            await pool.close();
            await pool.close();
            await assert.rejects(pool.run("diagnostic.echo", { value: 1 }), (error: unknown) => {
                assert.ok(error instanceof ComputeUnavailableError);
                assert.equal(error.reason, "closed");
                return true;
            });
        });
    });
}
