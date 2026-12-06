import { test } from "node:test";
import assert from "node:assert/strict";
import { loadComputeConfig } from "../src/infrastructure/compute/compute-config.js";
import { ConfigError } from "../src/infrastructure/persistence-config.js";

function failure(env: NodeJS.ProcessEnv): ConfigError {
    try {
        loadComputeConfig(env);
    } catch (error) {
        assert.ok(error instanceof ConfigError);
        return error;
    }
    return assert.fail("expected ConfigError");
}

void test("R3: los defectos coinciden con el spec y el valor vacío usa el defecto", () => {
    const defaults = {
        driver: "workerpool",
        minWorkers: 0,
        maxWorkers: 2,
        queueMax: 100,
        taskTimeoutMs: 30_000,
        shutdownTimeoutMs: 5000,
    };
    assert.deepEqual(loadComputeConfig({}), defaults);
    assert.deepEqual(
        loadComputeConfig({ COMPUTE_DRIVER: "", COMPUTE_MAX_WORKERS: "", COMPUTE_QUEUE_MAX: "" }),
        defaults,
    );
});

void test("R3: cada variable rechaza fuera de rango y no numérico, y acepta los extremos", () => {
    const ranges: [string, number, number][] = [
        ["COMPUTE_MIN_WORKERS", 0, 16],
        ["COMPUTE_MAX_WORKERS", 1, 32],
        ["COMPUTE_QUEUE_MAX", 0, 1000],
        ["COMPUTE_TASK_TIMEOUT_MS", 100, 600_000],
        ["COMPUTE_SHUTDOWN_TIMEOUT_MS", 500, 60_000],
    ];
    for (const [name, min, max] of ranges) {
        const extra = name === "COMPUTE_MIN_WORKERS" ? { COMPUTE_MAX_WORKERS: "32" } : {};
        assert.doesNotThrow(() => loadComputeConfig({ ...extra, [name]: String(min) }), name);
        assert.doesNotThrow(() => loadComputeConfig({ ...extra, [name]: String(max) }), name);
        assert.equal(failure({ ...extra, [name]: String(min - 1) }).message.split(" ")[0], name);
        assert.equal(failure({ ...extra, [name]: String(max + 1) }).message.split(" ")[0], name);
        assert.equal(failure({ ...extra, [name]: "abc" }).message.split(" ")[0], name);
    }
});

void test("R3: COMPUTE_MIN_WORKERS no puede superar COMPUTE_MAX_WORKERS", () => {
    assert.equal(
        failure({ COMPUTE_MIN_WORKERS: "3", COMPUTE_MAX_WORKERS: "2" }).message,
        "COMPUTE_MIN_WORKERS must not be higher than COMPUTE_MAX_WORKERS",
    );
    assert.equal(loadComputeConfig({ COMPUTE_MIN_WORKERS: "2", COMPUTE_MAX_WORKERS: "2" }).minWorkers, 2);
});

void test("R3: el driver admite workerpool e inline y rechaza otro sin repetir el valor", () => {
    assert.equal(loadComputeConfig({ COMPUTE_DRIVER: "inline" }).driver, "inline");
    assert.equal(loadComputeConfig({ COMPUTE_DRIVER: "workerpool" }).driver, "workerpool");
    const { message } = failure({ COMPUTE_DRIVER: "VALUESENTINEL" });
    assert.equal(message, "COMPUTE_DRIVER must be either workerpool or inline");
});
