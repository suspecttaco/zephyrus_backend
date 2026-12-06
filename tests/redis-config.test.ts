import { test } from "node:test";
import assert from "node:assert/strict";
import { loadRedisConfig } from "../src/infrastructure/connections/redis-config.js";
import { ConfigError } from "../src/infrastructure/persistence-config.js";

void test("sin REDIS_URL, vacía o con espacios queda deshabilitado sin error", () => {
    for (const env of [{}, { REDIS_URL: "" }, { REDIS_URL: "   " }]) {
        assert.deepEqual(loadRedisConfig(env), { enabled: false });
    }
});

void test("las URL válidas se habilitan con los tiempos por defecto", () => {
    for (const url of ["redis://localhost:6379", "redis://:pw@host:6380/2", "rediss://host", "redis://host/"]) {
        assert.deepEqual(loadRedisConfig({ REDIS_URL: url }), {
            enabled: true,
            url,
            connectTimeoutMs: 1000,
            commandTimeoutMs: 300,
        });
    }
});

void test("las URL inválidas lanzan ConfigError que nombra la variable y no repite el valor", () => {
    const invalid = [
        "not a url",
        "http://h",
        "redis://",
        "redis://h:99999",
        "redis://h/16",
        "redis://h/abc",
        "redis://u:SECRETSENTINEL@h:99999",
        "redis://u:SECRETSENTINEL@h/99",
    ];
    for (const url of invalid) {
        assert.throws(
            () => loadRedisConfig({ REDIS_URL: url }),
            (error: unknown) => {
                assert.ok(error instanceof ConfigError);
                assert.match(error.message, /^REDIS_URL /);
                assert.ok(!error.message.includes("SECRETSENTINEL"));
                assert.ok(!error.message.includes(url));
                return true;
            },
            url,
        );
    }
});

void test("REDIS_CONNECT_TIMEOUT_MS respeta sus límites", () => {
    const load = (value: string) => loadRedisConfig({ REDIS_URL: "redis://h", REDIS_CONNECT_TIMEOUT_MS: value });
    assert.equal((load("100") as { connectTimeoutMs: number }).connectTimeoutMs, 100);
    assert.equal((load("10000") as { connectTimeoutMs: number }).connectTimeoutMs, 10000);
    for (const bad of ["99", "10001", "abc", "1.5"]) {
        assert.throws(() => load(bad), /REDIS_CONNECT_TIMEOUT_MS must be an integer between 100 and 10000/, bad);
    }
});

void test("REDIS_COMMAND_TIMEOUT_MS respeta sus límites y los valores personalizados se propagan", () => {
    const load = (value: string) => loadRedisConfig({ REDIS_URL: "redis://h", REDIS_COMMAND_TIMEOUT_MS: value });
    assert.equal((load("50") as { commandTimeoutMs: number }).commandTimeoutMs, 50);
    assert.equal((load("5000") as { commandTimeoutMs: number }).commandTimeoutMs, 5000);
    for (const bad of ["49", "5001"]) {
        assert.throws(() => load(bad), /REDIS_COMMAND_TIMEOUT_MS must be an integer between 50 and 5000/, bad);
    }
    const custom = loadRedisConfig({
        REDIS_URL: "redis://h",
        REDIS_CONNECT_TIMEOUT_MS: "2500",
        REDIS_COMMAND_TIMEOUT_MS: "700",
    });
    assert.deepEqual(custom, { enabled: true, url: "redis://h", connectTimeoutMs: 2500, commandTimeoutMs: 700 });
});
