import { test } from "node:test";
import assert from "node:assert/strict";
import { ConfigError } from "../src/infrastructure/persistence-config.js";
import { loadLoginRateLimitConfig } from "../src/infrastructure/security/login-rate-limit-config.js";

void test("sin variables o vacías se usan los defectos 5, 20 y 900", () => {
    const expected = { maxAttempts: 5, maxAttemptsPerIp: 20, windowSeconds: 900 };
    assert.deepEqual(loadLoginRateLimitConfig({}), expected);
    assert.deepEqual(
        loadLoginRateLimitConfig({
            LOGIN_RATE_LIMIT_MAX: "",
            LOGIN_RATE_LIMIT_IP_MAX: "",
            LOGIN_RATE_LIMIT_WINDOW_SECONDS: "",
        }),
        expected,
    );
});

void test("los extremos de cada rango se aceptan", () => {
    assert.deepEqual(
        loadLoginRateLimitConfig({
            LOGIN_RATE_LIMIT_MAX: "100",
            LOGIN_RATE_LIMIT_IP_MAX: "1000",
            LOGIN_RATE_LIMIT_WINDOW_SECONDS: "86400",
        }),
        { maxAttempts: 100, maxAttemptsPerIp: 1000, windowSeconds: 86400 },
    );
    assert.deepEqual(
        loadLoginRateLimitConfig({
            LOGIN_RATE_LIMIT_MAX: "1",
            LOGIN_RATE_LIMIT_IP_MAX: "1",
            LOGIN_RATE_LIMIT_WINDOW_SECONDS: "10",
        }),
        { maxAttempts: 1, maxAttemptsPerIp: 1, windowSeconds: 10 },
    );
});

const INVALID: [string, string][] = [
    ["LOGIN_RATE_LIMIT_MAX", "0"],
    ["LOGIN_RATE_LIMIT_MAX", "101"],
    ["LOGIN_RATE_LIMIT_MAX", "abc"],
    ["LOGIN_RATE_LIMIT_MAX", "5.5"],
    ["LOGIN_RATE_LIMIT_IP_MAX", "0"],
    ["LOGIN_RATE_LIMIT_IP_MAX", "1001"],
    ["LOGIN_RATE_LIMIT_WINDOW_SECONDS", "9"],
    ["LOGIN_RATE_LIMIT_WINDOW_SECONDS", "86401"],
    ["LOGIN_RATE_LIMIT_WINDOW_SECONDS", "-900"],
];

for (const [name, value] of INVALID) {
    void test(`${name}="${value}" lanza ConfigError con el nombre y sin el valor`, () => {
        assert.throws(
            () => loadLoginRateLimitConfig({ [name]: value }),
            (error: unknown) => {
                assert.ok(error instanceof ConfigError);
                assert.ok(error.message.includes(name));
                assert.ok(!error.message.includes(`"${value}"`) && !error.message.endsWith(` ${value}`));
                return true;
            },
        );
    });
}
