export type PersistenceConfig =
    | { driver: "memory" }
    | {
          driver: "postgres";
          databaseUrl: string;
          poolMax: number;
          connectTimeoutMs: number;
          applicationName: string;
      };

export type PostgresPersistenceConfig = Extract<PersistenceConfig, { driver: "postgres" }>;

export class ConfigError extends Error {
    constructor(variable: string, problem: string) {
        super(`${variable} ${problem}`);
        this.name = "ConfigError";
    }
}

const APPLICATION_NAME = "zephyrus-api";

export function readInteger(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
    const raw = env[name];
    if (raw === undefined || raw === "") return fallback;
    const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    if (!Number.isSafeInteger(value) || value < min || value > max) {
        throw new ConfigError(name, `must be an integer between ${String(min)} and ${String(max)}`);
    }
    return value;
}

export function readBoolean(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
    const raw = env[name];
    if (raw === undefined || raw === "") return fallback;
    if (raw === "true") return true;
    if (raw === "false") return false;
    throw new ConfigError(name, "must be either true or false");
}

function readDatabaseUrl(env: NodeJS.ProcessEnv): string {
    const raw = env.DATABASE_URL;
    if (raw === undefined || raw === "") {
        throw new ConfigError("DATABASE_URL", "is required when PERSISTENCE_DRIVER=postgres");
    }
    let protocol: string;
    try {
        protocol = new URL(raw).protocol;
    } catch {
        throw new ConfigError("DATABASE_URL", "is not a valid URL");
    }
    if (protocol !== "postgres:" && protocol !== "postgresql:") {
        throw new ConfigError("DATABASE_URL", "must use the postgres:// or postgresql:// scheme");
    }
    return raw;
}

export function loadPostgresConfig(env: NodeJS.ProcessEnv): PostgresPersistenceConfig {
    return {
        driver: "postgres",
        databaseUrl: readDatabaseUrl(env),
        poolMax: readInteger(env, "DATABASE_POOL_MAX", 10, 1, 50),
        connectTimeoutMs: readInteger(env, "DATABASE_CONNECT_TIMEOUT_MS", 5000, 1000, 60_000),
        applicationName: APPLICATION_NAME,
    };
}

export function loadPersistenceConfig(env: NodeJS.ProcessEnv): PersistenceConfig {
    const driver =
        env.PERSISTENCE_DRIVER === undefined || env.PERSISTENCE_DRIVER === "" ? "memory" : env.PERSISTENCE_DRIVER;
    if (driver === "memory") return { driver };
    if (driver !== "postgres") {
        throw new ConfigError("PERSISTENCE_DRIVER", "must be either memory or postgres");
    }
    return loadPostgresConfig(env);
}
