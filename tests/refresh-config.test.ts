import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_REFRESH_RATE_LIMIT_CONFIG, DEFAULT_SESSION_CONFIG } from "../src/application/session-config.js";
import { ConfigError } from "../src/infrastructure/persistence-config.js";
import {
    loadCookieConfig,
    loadRefreshRateLimitConfig,
    loadSessionConfig,
} from "../src/infrastructure/security/session-config.js";

const DAY_MS = 86_400_000;

void test("R15: sin variables rigen 7 d de inactividad, 30 d absolutos, gracia de 10 s y tope de 10 sesiones", () => {
    assert.deepEqual(loadSessionConfig({}), DEFAULT_SESSION_CONFIG);
    assert.deepEqual(loadSessionConfig({ REFRESH_TOKEN_IDLE_TTL: "", REFRESH_MAX_SESSIONS_PER_USER: "" }), {
        idleTtlMs: 7 * DAY_MS,
        absoluteTtlMs: 30 * DAY_MS,
        reuseGraceMs: 10_000,
        maxSessionsPerUser: 10,
    });
});

void test("R15: acepta duraciones en dias, horas y minutos dentro de rango", () => {
    const config = loadSessionConfig({
        REFRESH_TOKEN_IDLE_TTL: "90m",
        REFRESH_TOKEN_ABSOLUTE_TTL: "36h",
        REFRESH_REUSE_GRACE_SECONDS: "0",
        REFRESH_MAX_SESSIONS_PER_USER: "50",
    });
    assert.deepEqual(config, {
        idleTtlMs: 5_400_000,
        absoluteTtlMs: 129_600_000,
        reuseGraceMs: 0,
        maxSessionsPerUser: 50,
    });
    assert.equal(
        loadSessionConfig({ REFRESH_TOKEN_IDLE_TTL: "90d", REFRESH_TOKEN_ABSOLUTE_TTL: "365d" }).idleTtlMs,
        90 * DAY_MS,
    );
});

void test("R15: los limites de las duraciones, la gracia y el tope fallan con el nombre de la variable", () => {
    const failing: [Record<string, string>, string][] = [
        [{ REFRESH_TOKEN_IDLE_TTL: "59m" }, "REFRESH_TOKEN_IDLE_TTL"],
        [{ REFRESH_TOKEN_IDLE_TTL: "91d", REFRESH_TOKEN_ABSOLUTE_TTL: "365d" }, "REFRESH_TOKEN_IDLE_TTL"],
        [{ REFRESH_TOKEN_IDLE_TTL: "7days" }, "REFRESH_TOKEN_IDLE_TTL"],
        [{ REFRESH_TOKEN_IDLE_TTL: "3600s" }, "REFRESH_TOKEN_IDLE_TTL"],
        [{ REFRESH_TOKEN_ABSOLUTE_TTL: "366d" }, "REFRESH_TOKEN_ABSOLUTE_TTL"],
        [{ REFRESH_TOKEN_ABSOLUTE_TTL: "abc" }, "REFRESH_TOKEN_ABSOLUTE_TTL"],
        [{ REFRESH_REUSE_GRACE_SECONDS: "61" }, "REFRESH_REUSE_GRACE_SECONDS"],
        [{ REFRESH_REUSE_GRACE_SECONDS: "-1" }, "REFRESH_REUSE_GRACE_SECONDS"],
        [{ REFRESH_MAX_SESSIONS_PER_USER: "0" }, "REFRESH_MAX_SESSIONS_PER_USER"],
        [{ REFRESH_MAX_SESSIONS_PER_USER: "51" }, "REFRESH_MAX_SESSIONS_PER_USER"],
    ];
    for (const [env, variable] of failing) {
        assert.throws(
            () => loadSessionConfig(env),
            (error: unknown) => error instanceof ConfigError && error.message.startsWith(variable),
            JSON.stringify(env),
        );
    }
});

void test("R15: el tope absoluto no puede ser menor que la inactividad", () => {
    assert.throws(
        () => loadSessionConfig({ REFRESH_TOKEN_IDLE_TTL: "10d", REFRESH_TOKEN_ABSOLUTE_TTL: "9d" }),
        (error: unknown) => error instanceof ConfigError && error.message.startsWith("REFRESH_TOKEN_ABSOLUTE_TTL"),
    );
    assert.equal(
        loadSessionConfig({ REFRESH_TOKEN_IDLE_TTL: "10d", REFRESH_TOKEN_ABSOLUTE_TTL: "10d" }).absoluteTtlMs,
        10 * DAY_MS,
    );
    assert.throws(() => loadSessionConfig({ REFRESH_TOKEN_IDLE_TTL: "40d" }), ConfigError);
});

void test("R15: el limite de renovaciones tiene 30 fallos por 900 s y se valida", () => {
    assert.deepEqual(loadRefreshRateLimitConfig({}), DEFAULT_REFRESH_RATE_LIMIT_CONFIG);
    assert.deepEqual(
        loadRefreshRateLimitConfig({ REFRESH_RATE_LIMIT_MAX: "1000", REFRESH_RATE_LIMIT_WINDOW_SECONDS: "10" }),
        { maxAttempts: 1000, windowSeconds: 10 },
    );
    for (const env of [
        { REFRESH_RATE_LIMIT_MAX: "0" },
        { REFRESH_RATE_LIMIT_MAX: "1001" },
        { REFRESH_RATE_LIMIT_WINDOW_SECONDS: "9" },
        { REFRESH_RATE_LIMIT_WINDOW_SECONDS: "86401" },
        { REFRESH_RATE_LIMIT_MAX: "treinta" },
    ]) {
        assert.throws(() => loadRefreshRateLimitConfig(env), ConfigError, JSON.stringify(env));
    }
});

void test("R3: Secure por defecto solo en produccion y CORS con credenciales apagado", () => {
    assert.deepEqual(loadCookieConfig({}), { secure: false, allowCredentials: false });
    assert.equal(loadCookieConfig({ NODE_ENV: "production" }).secure, true);
    assert.equal(loadCookieConfig({ NODE_ENV: " Production " }).secure, true);
    assert.equal(loadCookieConfig({ NODE_ENV: "production", REFRESH_COOKIE_SECURE: "false" }).secure, false);
    assert.equal(loadCookieConfig({ REFRESH_COOKIE_SECURE: "true" }).secure, true);
    assert.equal(loadCookieConfig({ CORS_ALLOW_CREDENTIALS: "true" }).allowCredentials, true);
    assert.throws(() => loadCookieConfig({ REFRESH_COOKIE_SECURE: "yes" }), ConfigError);
    assert.throws(() => loadCookieConfig({ CORS_ALLOW_CREDENTIALS: "1" }), ConfigError);
});
