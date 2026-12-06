import { test } from "node:test";
import assert from "node:assert/strict";
import { childEnvironment } from "./support/process-helpers.js";

void test("R6: sin NODE_V8_COVERAGE el entorno del hijo es el de siempre", () => {
    assert.deepEqual(childEnvironment({ A: "1" }, { PATH: "/bin" }), { PATH: "/bin", A: "1" });
});

void test("R6: con NODE_V8_COVERAGE definida se reenvia al hijo", () => {
    assert.deepEqual(childEnvironment({ A: "1" }, { PATH: "/bin", NODE_V8_COVERAGE: "v8-data" }), {
        PATH: "/bin",
        NODE_V8_COVERAGE: "v8-data",
        A: "1",
    });
});

void test("R6: el entorno explicito de la prueba prevalece sobre la variable heredada", () => {
    const env = childEnvironment({ NODE_V8_COVERAGE: "other-data" }, { PATH: "/bin", NODE_V8_COVERAGE: "v8-data" });
    assert.equal(env.NODE_V8_COVERAGE, "other-data");
});

void test("R6: no hereda otras variables del padre", () => {
    assert.deepEqual(childEnvironment({}, { PATH: "/bin", SECRET: "x" }), { PATH: "/bin" });
});
