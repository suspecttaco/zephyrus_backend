import { inspect } from "node:util";
import { ConfigError, readInteger } from "../persistence-config.js";

const REDACTED = "[redacted]";
const DEVELOPMENT_SECRET_PREFIX = "dev-only-";
export const DEVELOPMENT_JWT_SECRET = `${DEVELOPMENT_SECRET_PREFIX}zephyrus-jwt-secret-not-for-production`;
const DEFAULT_EXPIRES_IN = "1h";
const DURATION_PATTERN = /^([1-9]\d{0,5})([smhd])$/;
const UNIT_SECONDS = { s: 1, m: 60, h: 3600, d: 86_400 } as const;

export const JWT_LIMITS = {
    secretMinBytes: 32,
    secretMaxBytes: 256,
    expiresInSeconds: { min: 60, max: 86_400 },
    clockToleranceSeconds: { min: 0, max: 60 },
} as const;

export class Secret {
    readonly #value: string;

    constructor(value: string) {
        this.#value = value;
    }

    bytes(): Uint8Array {
        return new TextEncoder().encode(this.#value);
    }

    toString(): string {
        return REDACTED;
    }

    toJSON(): string {
        return REDACTED;
    }

    [inspect.custom](): string {
        return REDACTED;
    }
}

export interface JwtConfig {
    secret: Secret;
    previousSecret?: Secret;
    expiresInSeconds: number;
    clockToleranceSeconds: number;
    usingDevelopmentSecret: boolean;
    usingWeakSecret: boolean;
}

export function parseDuration(raw: string): number | undefined {
    const match = DURATION_PATTERN.exec(raw);
    if (!match) return undefined;
    return Number(match[1]) * UNIT_SECONDS[match[2] as keyof typeof UNIT_SECONDS];
}

function isProduction(env: NodeJS.ProcessEnv): boolean {
    return (env.NODE_ENV ?? "").trim().toLowerCase() === "production";
}

function readSecret(raw: string, name: string, production: boolean): Secret {
    if (raw !== raw.trim()) throw new ConfigError(name, "must not have leading or trailing whitespace");
    const bytes = Buffer.byteLength(raw, "utf8");
    if (production && bytes < JWT_LIMITS.secretMinBytes) {
        throw new ConfigError(name, `must be at least ${String(JWT_LIMITS.secretMinBytes)} bytes long`);
    }
    if (bytes > JWT_LIMITS.secretMaxBytes) {
        throw new ConfigError(name, `must be at most ${String(JWT_LIMITS.secretMaxBytes)} bytes long`);
    }
    if (production && raw.startsWith(DEVELOPMENT_SECRET_PREFIX)) {
        throw new ConfigError(name, "must not be the development example");
    }
    return new Secret(raw);
}

function readExpiresIn(env: NodeJS.ProcessEnv): number {
    const raw = env.JWT_EXPIRES_IN === undefined || env.JWT_EXPIRES_IN === "" ? DEFAULT_EXPIRES_IN : env.JWT_EXPIRES_IN;
    const seconds = parseDuration(raw);
    const { min, max } = JWT_LIMITS.expiresInSeconds;
    if (seconds === undefined || seconds < min || seconds > max) {
        throw new ConfigError("JWT_EXPIRES_IN", "must be a duration such as 15m, 1h or 1d between 1m and 24h");
    }
    return seconds;
}

function isWeak(raw: string): boolean {
    return Buffer.byteLength(raw, "utf8") < JWT_LIMITS.secretMinBytes;
}

export function loadJwtConfig(env: NodeJS.ProcessEnv): JwtConfig {
    const production = isProduction(env);
    const explicit = env.JWT_SECRET === "" ? undefined : env.JWT_SECRET;
    if (explicit === undefined && production) throw new ConfigError("JWT_SECRET", "is required");
    const rawSecret = explicit ?? DEVELOPMENT_JWT_SECRET;
    const secret = readSecret(rawSecret, "JWT_SECRET", production);

    const rawPrevious = env.JWT_SECRET_PREVIOUS;
    let previousSecret: Secret | undefined;
    if (rawPrevious !== undefined && rawPrevious !== "") {
        previousSecret = readSecret(rawPrevious, "JWT_SECRET_PREVIOUS", production);
        if (rawPrevious === rawSecret) throw new ConfigError("JWT_SECRET_PREVIOUS", "must differ from JWT_SECRET");
    }

    const { min, max } = JWT_LIMITS.clockToleranceSeconds;
    const config: JwtConfig = {
        secret,
        expiresInSeconds: readExpiresIn(env),
        clockToleranceSeconds: readInteger(env, "JWT_CLOCK_TOLERANCE_SECONDS", 5, min, max),
        usingDevelopmentSecret: !production && rawSecret.startsWith(DEVELOPMENT_SECRET_PREFIX),
        usingWeakSecret: !production && (isWeak(rawSecret) || (rawPrevious ? isWeak(rawPrevious) : false)),
    };
    if (previousSecret) config.previousSecret = previousSecret;
    return config;
}
