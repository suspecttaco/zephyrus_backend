import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigError } from "../src/infrastructure/persistence-config.js";
import { loadLogConfig } from "../src/infrastructure/log-config.js";

void test("sin variable o vacía el nivel es info", () => {
    assert.deepEqual(loadLogConfig({}), { level: "info" });
    assert.deepEqual(loadLogConfig({ LOG_LEVEL: "" }), { level: "info" });
});

for (const level of ["debug", "info", "warn", "error", "silent"]) {
    void test(`LOG_LEVEL=${level} se acepta tal cual`, () => {
        assert.deepEqual(loadLogConfig({ LOG_LEVEL: level }), { level });
    });
}

for (const raw of ["   ", "INFO ", "Info", "verbose", "trace", "0", " warn"]) {
    void test(`LOG_LEVEL=${JSON.stringify(raw)} aborta con un mensaje que no incluye otras variables`, () => {
        assert.throws(
            () => loadLogConfig({ LOG_LEVEL: raw, JWT_SECRET: "super-secreto-0123456789" }),
            (error: unknown) => {
                assert.ok(error instanceof ConfigError);
                assert.match(error.message, /LOG_LEVEL must be one of debug, info, warn, error, silent/);
                assert.doesNotMatch(error.message, /JWT_SECRET|super-secreto/);
                return true;
            },
        );
    });
}

void test(".env.example documenta LOG_LEVEL con el defecto info y todos los valores", () => {
    const example = readFileSync(join(import.meta.dirname, "..", ".env.example"), "utf8");
    assert.match(example, /^# LOG_LEVEL=info$/m);
    for (const level of ["debug", "info", "warn", "error", "silent"]) assert.ok(example.includes(level), level);
});
