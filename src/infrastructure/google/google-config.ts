import { DEFAULT_GOOGLE_RETURN_LIMIT } from "../../application/google-return-throttle.js";
import { ConfigError } from "../persistence-config.js";
import { publicUrlOf } from "../public-url.js";
import { Secret } from "../security/jwt-config.js";

export interface GoogleEndpoints {
    authorization: string;
    token: string;
    certs: string;
    issuers: string[];
}

export interface GoogleConfig {
    clientId: string;
    clientSecret: Secret;
    publicUrl: string;
    endpoints: GoogleEndpoints;
    rateLimitPerIp: number;
}

const GOOGLE_ENDPOINTS: GoogleEndpoints = {
    authorization: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    certs: "https://www.googleapis.com/oauth2/v3/certs",
    issuers: ["https://accounts.google.com", "accounts.google.com"],
};

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function loadGoogleConfig(env: NodeJS.ProcessEnv): GoogleConfig | undefined {
    const production = env.NODE_ENV?.trim().toLowerCase() === "production";
    const endpoints = endpointsOf(env, production);
    const clientId = text(env, "GOOGLE_AUTH_CLIENT_ID");
    const clientSecret = text(env, "GOOGLE_AUTH_CLIENT_SECRET");
    if (clientId === undefined && clientSecret === undefined) return undefined;
    if (clientId === undefined) throw new ConfigError("GOOGLE_AUTH_CLIENT_ID", "is required with the client secret");
    if (clientSecret === undefined) {
        throw new ConfigError("GOOGLE_AUTH_CLIENT_SECRET", "is required with the client id");
    }
    return {
        clientId,
        clientSecret: new Secret(clientSecret),
        publicUrl: publicUrlOf(env, production),
        endpoints,
        rateLimitPerIp: rateLimitOf(env),
    };
}

// La variable solo existe para el doble de pruebas: en producción permitiría suplantar a Google.
function endpointsOf(env: NodeJS.ProcessEnv, production: boolean): GoogleEndpoints {
    const raw = text(env, "GOOGLE_AUTH_ISSUER_URL");
    if (raw === undefined) return GOOGLE_ENDPOINTS;
    if (production) throw new ConfigError("GOOGLE_AUTH_ISSUER_URL", "is not allowed in production");
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new ConfigError("GOOGLE_AUTH_ISSUER_URL", "must be an absolute URL");
    }
    const plain = !url.search && !url.hash && !url.username && !url.password;
    if (!["http:", "https:"].includes(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname) || !plain) {
        throw new ConfigError("GOOGLE_AUTH_ISSUER_URL", "must be a loopback URL");
    }
    const issuer = url.href.replace(/\/+$/, "");
    return {
        authorization: `${issuer}/authorize`,
        token: `${issuer}/token`,
        certs: `${issuer}/certs`,
        issuers: [issuer],
    };
}

function rateLimitOf(env: NodeJS.ProcessEnv): number {
    const raw = text(env, "GOOGLE_AUTH_RATE_LIMIT_IP_MAX");
    if (raw === undefined) return DEFAULT_GOOGLE_RETURN_LIMIT;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 1) {
        throw new ConfigError("GOOGLE_AUTH_RATE_LIMIT_IP_MAX", "must be a positive integer");
    }
    return value;
}

function text(env: NodeJS.ProcessEnv, name: string): string | undefined {
    const value = env[name]?.trim();
    return value === "" ? undefined : value;
}
