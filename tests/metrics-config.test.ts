import { test } from "node:test";
import assert from "node:assert/strict";
import { ConfigError } from "../src/infrastructure/persistence-config.js";
import { loadMetricsConfig } from "../src/infrastructure/security/metrics-config.js";

void test("R7: sin METRICS_TOKEN las metricas quedan deshabilitadas", () => {
    assert.deepEqual(loadMetricsConfig({}), { token: undefined });
});

void test("R7: un token de 16 caracteres o mas se acepta tal cual", () => {
    assert.deepEqual(loadMetricsConfig({ METRICS_TOKEN: "a".repeat(16) }), { token: "a".repeat(16) });
});

void test("R7: un token de menos de 16 caracteres es un error de configuracion que no revela el valor", () => {
    assert.throws(
        () => loadMetricsConfig({ METRICS_TOKEN: "corto-secreto" }),
        (error: unknown) =>
            error instanceof ConfigError &&
            error.message.includes("METRICS_TOKEN") &&
            !error.message.includes("corto-secreto"),
    );
});

void test("R7: un token vacio es un error de configuracion", () => {
    assert.throws(() => loadMetricsConfig({ METRICS_TOKEN: "" }), ConfigError);
});
