import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadProjectionConfig } from "../src/infrastructure/projections/projection-config.js";
import { ConfigError } from "../src/infrastructure/persistence-config.js";

void test("R16: los valores por defecto son 30000 ms y lotes de 200", () => {
    assert.deepEqual(loadProjectionConfig({}), { catchUpIntervalMs: 30_000, batchSize: 200 });
    assert.equal(loadProjectionConfig({ PROJECTION_BATCH_SIZE: "" }).batchSize, 200);
});

void test("R6/R16: los limites de cada variable se aceptan y lo que queda fuera se rechaza con ConfigError", () => {
    const ranges: [string, number, number][] = [
        ["PROJECTION_CATCHUP_INTERVAL_MS", 1000, 3_600_000],
        ["PROJECTION_BATCH_SIZE", 1, 1000],
    ];
    for (const [name, min, max] of ranges) {
        assert.doesNotThrow(() => loadProjectionConfig({ [name]: String(min) }), `${name} min`);
        assert.doesNotThrow(() => loadProjectionConfig({ [name]: String(max) }), `${name} max`);
        for (const bad of [String(min - 1), String(max + 1), "abc", "1.5", "-1", " 5", "1e3"]) {
            assert.throws(() => loadProjectionConfig({ [name]: bad }), ConfigError, `${name}=${bad}`);
        }
    }
});

void test("R16: los valores validos llegan a la configuracion", () => {
    assert.deepEqual(loadProjectionConfig({ PROJECTION_CATCHUP_INTERVAL_MS: "5000", PROJECTION_BATCH_SIZE: "50" }), {
        catchUpIntervalMs: 5000,
        batchSize: 50,
    });
});

void test("R16: el mensaje nombra la variable y no repite el valor", () => {
    for (const name of ["PROJECTION_CATCHUP_INTERVAL_MS", "PROJECTION_BATCH_SIZE"]) {
        assert.throws(
            () => loadProjectionConfig({ [name]: "SECRETVALUE" }),
            (error: unknown) =>
                error instanceof ConfigError &&
                error.message.startsWith(name) &&
                !error.message.includes("SECRETVALUE"),
        );
    }
});

void test("R16: .env.example documenta las dos variables y el comando de reconstruccion", () => {
    const example = readFileSync(join(import.meta.dirname, "..", ".env.example"), "utf8");
    assert.match(example, /^# PROJECTION_CATCHUP_INTERVAL_MS=30000$/m);
    assert.match(example, /^# PROJECTION_BATCH_SIZE=200$/m);
    assert.match(example, /npm run projections:rebuild/);
});
