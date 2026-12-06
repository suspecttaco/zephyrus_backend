import { test } from "node:test";
import assert from "node:assert/strict";
import { loadRealtimeConfig } from "../src/infrastructure/realtime/realtime-config.js";
import { ConfigError } from "../src/infrastructure/persistence-config.js";

void test("los defectos del canal en tiempo real son los documentados", () => {
    assert.deepEqual(loadRealtimeConfig({}), {
        enabled: true,
        heartbeatIntervalMs: 30_000,
        maxConnectionsPerUser: 5,
        maxBufferedBytes: 1_048_576,
        allowedOrigins: [],
    });
});

void test("una variable vacia vale el defecto y los valores validos se leen", () => {
    assert.equal(loadRealtimeConfig({ WS_HEARTBEAT_INTERVAL_MS: "" }).heartbeatIntervalMs, 30_000);
    assert.deepEqual(
        loadRealtimeConfig({
            WS_ENABLED: "false",
            WS_HEARTBEAT_INTERVAL_MS: "5000",
            WS_MAX_CONNECTIONS_PER_USER: "2",
            WS_MAX_BUFFERED_BYTES: "2048",
            WS_ALLOWED_ORIGINS: "https://app.example.com",
        }),
        {
            enabled: false,
            heartbeatIntervalMs: 5000,
            maxConnectionsPerUser: 2,
            maxBufferedBytes: 2048,
            allowedOrigins: ["https://app.example.com"],
        },
    );
});

void test("cada variable fuera de rango o mal formada aborta con ConfigError", () => {
    for (const env of [
        { WS_ENABLED: "yes" },
        { WS_HEARTBEAT_INTERVAL_MS: "999" },
        { WS_HEARTBEAT_INTERVAL_MS: "600001" },
        { WS_HEARTBEAT_INTERVAL_MS: "abc" },
        { WS_MAX_CONNECTIONS_PER_USER: "0" },
        { WS_MAX_CONNECTIONS_PER_USER: "101" },
        { WS_MAX_BUFFERED_BYTES: "1023" },
        { WS_MAX_BUFFERED_BYTES: "67108865" },
        { WS_ALLOWED_ORIGINS: "app.example.com" },
        { WS_ALLOWED_ORIGINS: "https://app.example.com/path" },
        { WS_ALLOWED_ORIGINS: "ftp://app.example.com" },
    ]) {
        assert.throws(() => loadRealtimeConfig(env), ConfigError, JSON.stringify(env));
    }
});

void test("el minimo del heartbeat baja a 20 ms solo con NODE_ENV=test", () => {
    assert.equal(loadRealtimeConfig({ NODE_ENV: "test", WS_HEARTBEAT_INTERVAL_MS: "20" }).heartbeatIntervalMs, 20);
    assert.throws(() => loadRealtimeConfig({ NODE_ENV: "test", WS_HEARTBEAT_INTERVAL_MS: "19" }), ConfigError);
    assert.throws(() => loadRealtimeConfig({ NODE_ENV: "production", WS_HEARTBEAT_INTERVAL_MS: "20" }), ConfigError);
    assert.throws(() => loadRealtimeConfig({ WS_HEARTBEAT_INTERVAL_MS: "20" }), ConfigError);
});

void test("WS_ALLOWED_ORIGINS tolera espacios y entradas vacias", () => {
    assert.deepEqual(
        loadRealtimeConfig({ WS_ALLOWED_ORIGINS: " https://a.example.com , ,http://localhost:5173," }).allowedOrigins,
        ["https://a.example.com", "http://localhost:5173"],
    );
    assert.deepEqual(loadRealtimeConfig({ WS_ALLOWED_ORIGINS: " , " }).allowedOrigins, []);
});
