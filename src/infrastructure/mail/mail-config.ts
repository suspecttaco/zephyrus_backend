import { DEFAULT_ACCOUNT_EMAIL_RATE_LIMIT_CONFIG } from "../../application/account-email-throttle.js";
import type { AccountEmailRateLimitConfig } from "../../application/account-email-throttle.js";
import { ConfigError } from "../persistence-config.js";

export interface GmailConfig {
    clientId: string;
    clientSecret: string;
    refreshToken: string;
    fromAddress: string;
    fromName: string;
}

export interface MailConfig {
    driver: "none" | "console" | "file" | "gmail";
    outboxDir: string | undefined;
    publicUrl: string;
    dailyCap: number;
    rateLimit: AccountEmailRateLimitConfig;
    gmail: GmailConfig | undefined;
}

const DRIVERS = ["none", "console", "file", "gmail"] as const;
const DEFAULT_DAILY_CAP = 300;

export function loadMailConfig(env: NodeJS.ProcessEnv): MailConfig {
    const driver = driverOf(env);
    const production = env.NODE_ENV?.trim().toLowerCase() === "production";
    if (production && (driver === "console" || driver === "file")) {
        throw new ConfigError("MAIL_DRIVER", "console and file are not allowed in production");
    }
    const outboxDir = text(env, "MAIL_OUTBOX_DIR");
    if (driver === "file" && !outboxDir) throw new ConfigError("MAIL_OUTBOX_DIR", "is required with MAIL_DRIVER=file");
    return {
        driver,
        outboxDir,
        publicUrl: driver === "none" ? "" : publicUrlOf(env, production && driver === "gmail"),
        dailyCap: positive(env, "MAIL_DAILY_CAP", DEFAULT_DAILY_CAP),
        rateLimit: {
            maxPerAccount: positive(
                env,
                "ACCOUNT_EMAIL_RATE_LIMIT_MAX",
                DEFAULT_ACCOUNT_EMAIL_RATE_LIMIT_CONFIG.maxPerAccount,
            ),
            maxPerIp: positive(
                env,
                "ACCOUNT_EMAIL_RATE_LIMIT_IP_MAX",
                DEFAULT_ACCOUNT_EMAIL_RATE_LIMIT_CONFIG.maxPerIp,
            ),
        },
        gmail: driver === "gmail" ? gmailOf(env) : undefined,
    };
}

function driverOf(env: NodeJS.ProcessEnv): MailConfig["driver"] {
    const raw = text(env, "MAIL_DRIVER") ?? "none";
    const driver = DRIVERS.find((candidate) => candidate === raw);
    if (!driver) throw new ConfigError("MAIL_DRIVER", `must be one of ${DRIVERS.join(", ")}`);
    return driver;
}

function gmailOf(env: NodeJS.ProcessEnv): GmailConfig {
    return {
        clientId: required(env, "GMAIL_CLIENT_ID"),
        clientSecret: required(env, "GMAIL_CLIENT_SECRET"),
        refreshToken: required(env, "GMAIL_REFRESH_TOKEN"),
        fromAddress: required(env, "MAIL_FROM_ADDRESS"),
        fromName: text(env, "MAIL_FROM_NAME") ?? "Zephyrus",
    };
}

function publicUrlOf(env: NodeJS.ProcessEnv, requireHttps: boolean): string {
    const raw = required(env, "APP_PUBLIC_URL");
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new ConfigError("APP_PUBLIC_URL", "must be an absolute URL");
    }
    if (url.protocol !== "https:" && (requireHttps || url.protocol !== "http:")) {
        throw new ConfigError("APP_PUBLIC_URL", requireHttps ? "must use https" : "must use http or https");
    }
    if (url.search || url.hash || url.username || url.password) {
        throw new ConfigError("APP_PUBLIC_URL", "must not carry credentials, query or fragment");
    }
    return url.href.replace(/\/+$/, "");
}

function text(env: NodeJS.ProcessEnv, name: string): string | undefined {
    const value = env[name]?.trim();
    return value === "" ? undefined : value;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
    const value = text(env, name);
    if (value === undefined) throw new ConfigError(name, "is required to send mail");
    return value;
}

function positive(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
    const raw = text(env, name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 1) throw new ConfigError(name, "must be a positive integer");
    return value;
}
