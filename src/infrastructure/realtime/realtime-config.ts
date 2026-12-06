import { ConfigError, readBoolean, readInteger } from "../persistence-config.js";

export interface RealtimeConfig {
    enabled: boolean;
    heartbeatIntervalMs: number;
    maxConnectionsPerUser: number;
    maxBufferedBytes: number;
    allowedOrigins: readonly string[];
}

export const REALTIME_LIMITS = {
    heartbeatIntervalMs: { min: 1000, testMin: 20, max: 600_000, default: 30_000 },
    maxConnectionsPerUser: { min: 1, max: 100, default: 5 },
    maxBufferedBytes: { min: 1024, max: 67_108_864, default: 1_048_576 },
} as const;

function readOrigins(env: NodeJS.ProcessEnv): string[] {
    const raw = env.WS_ALLOWED_ORIGINS;
    if (raw === undefined) return [];
    return raw
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "")
        .map((entry) => {
            let origin: string | undefined;
            try {
                const url = new URL(entry);
                if ((url.protocol === "http:" || url.protocol === "https:") && url.origin === entry)
                    origin = url.origin;
            } catch {
                origin = undefined;
            }
            if (origin === undefined) {
                throw new ConfigError("WS_ALLOWED_ORIGINS", "must list origins such as https://app.example.com");
            }
            return origin;
        });
}

export function loadRealtimeConfig(env: NodeJS.ProcessEnv): RealtimeConfig {
    const { heartbeatIntervalMs, maxConnectionsPerUser, maxBufferedBytes } = REALTIME_LIMITS;
    // El mínimo bajo solo existe para que las pruebas no esperen 30 s por ciclo.
    const heartbeatMin = env.NODE_ENV === "test" ? heartbeatIntervalMs.testMin : heartbeatIntervalMs.min;
    return {
        enabled: readBoolean(env, "WS_ENABLED", true),
        heartbeatIntervalMs: readInteger(
            env,
            "WS_HEARTBEAT_INTERVAL_MS",
            heartbeatIntervalMs.default,
            heartbeatMin,
            heartbeatIntervalMs.max,
        ),
        maxConnectionsPerUser: readInteger(
            env,
            "WS_MAX_CONNECTIONS_PER_USER",
            maxConnectionsPerUser.default,
            maxConnectionsPerUser.min,
            maxConnectionsPerUser.max,
        ),
        maxBufferedBytes: readInteger(
            env,
            "WS_MAX_BUFFERED_BYTES",
            maxBufferedBytes.default,
            maxBufferedBytes.min,
            maxBufferedBytes.max,
        ),
        allowedOrigins: readOrigins(env),
    };
}
