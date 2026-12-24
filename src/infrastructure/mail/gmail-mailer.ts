import { randomUUID } from "node:crypto";
import { log } from "../../application/logging/logger.js";
import { MailRejectedError, MailUnavailableError } from "../../application/mailer.js";
import type { MailMessage, Mailer } from "../../application/mailer.js";
import type { GmailConfig } from "./mail-config.js";

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GMAIL_SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";

const TIMEOUT_MS = 10_000;
const EXPIRY_MARGIN_MS = 60_000;
const RESERVED_DOMAIN = /(^|\.)(test|example|invalid)$|(^|\.)example\.(com|org|net)$/i;
const QUOTA_REASON = /rateLimitExceeded|userRateLimitExceeded|dailyLimitExceeded|quotaExceeded/;

export interface GmailMailerDependencies {
    fetch?: typeof fetch;
    now?: () => number;
}

export class GmailMailer implements Mailer {
    readonly driver = "gmail";
    private readonly fetch: typeof fetch;
    private readonly now: () => number;
    private cached: { token: string; expiresAt: number } | undefined;

    constructor(
        private readonly config: GmailConfig,
        deps: GmailMailerDependencies = {},
    ) {
        this.fetch = deps.fetch ?? fetch;
        this.now = deps.now ?? Date.now;
    }

    async send(message: MailMessage): Promise<void> {
        const domain = message.to.slice(message.to.lastIndexOf("@") + 1);
        if (RESERVED_DOMAIN.test(domain)) {
            log.info("mail_skipped_reserved_domain");
            return;
        }
        const raw = Buffer.from(buildMime(this.config, message), "utf8").toString("base64url");
        let response = await this.post(raw, await this.accessToken());
        if (response.status === 401) {
            this.cached = undefined;
            response = await this.post(raw, await this.accessToken());
        }
        if (response.ok) {
            log.info("mail_sent");
            return;
        }
        const { status } = response;
        const detail = await response.text().catch(() => "");
        if (status === 429 || status >= 500 || (status === 403 && QUOTA_REASON.test(detail))) {
            throw new MailUnavailableError(`gmail answered ${String(status)}`);
        }
        throw new MailRejectedError(`gmail answered ${String(status)}`);
    }

    async verify(): Promise<void> {
        this.cached = undefined;
        await this.accessToken();
    }

    private post(raw: string, token: string): Promise<Response> {
        return this.request(GMAIL_SEND_URL, {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({ raw }),
        });
    }

    private async accessToken(): Promise<string> {
        if (this.cached && this.cached.expiresAt > this.now()) return this.cached.token;
        const response = await this.request(GOOGLE_TOKEN_URL, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                grant_type: "refresh_token",
                client_id: this.config.clientId,
                client_secret: this.config.clientSecret,
                refresh_token: this.config.refreshToken,
            }).toString(),
        });
        const body = (await response.json().catch(() => ({}))) as {
            access_token?: string;
            expires_in?: number;
            error?: string;
        };
        if (response.status === 429 || response.status >= 500) {
            throw new MailUnavailableError(`google token endpoint answered ${String(response.status)}`);
        }
        if (!response.ok || !body.access_token) {
            // Solo el código de error: el cuerpo y la petición llevan secretos.
            log.error("mail_auth_failed", { status: response.status, reason: errorCode(body.error) });
            throw new MailRejectedError("google refused the mail credential");
        }
        const lifetimeMs = (body.expires_in ?? 3600) * 1000;
        this.cached = { token: body.access_token, expiresAt: this.now() + lifetimeMs - EXPIRY_MARGIN_MS };
        return body.access_token;
    }

    private async request(url: string, init: RequestInit): Promise<Response> {
        try {
            return await this.fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
        } catch {
            throw new MailUnavailableError("google is unreachable");
        }
    }
}

function errorCode(value: unknown): string {
    return typeof value === "string" && /^[a-z_]{1,40}$/.test(value) ? value : "unknown";
}

function header(value: string): string {
    if (/[\r\n]/.test(value)) throw new MailRejectedError("mail headers cannot contain line breaks");
    return value;
}

function encodedWord(value: string): string {
    return `=?UTF-8?B?${Buffer.from(header(value), "utf8").toString("base64")}?=`;
}

function base64Lines(value: string): string {
    return Buffer.from(value, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");
}

export function buildMime(
    from: Pick<GmailConfig, "fromAddress" | "fromName">,
    message: MailMessage,
    boundary: string = randomUUID(),
): string {
    const part = (type: string, content: string): string[] => [
        `--${boundary}`,
        `Content-Type: ${type}; charset=UTF-8`,
        "Content-Transfer-Encoding: base64",
        "",
        base64Lines(content),
    ];
    return [
        `From: ${encodedWord(from.fromName)} <${header(from.fromAddress)}>`,
        `To: ${header(message.to)}`,
        `Subject: ${encodedWord(message.subject)}`,
        "MIME-Version: 1.0",
        `Content-Type: multipart/alternative; boundary="${boundary}"`,
        "",
        ...part("text/plain", message.text),
        ...part("text/html", message.html),
        `--${boundary}--`,
        "",
    ].join("\r\n");
}
