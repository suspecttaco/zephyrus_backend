import { ConfigError } from "./persistence-config.js";

export function publicUrlOf(env: NodeJS.ProcessEnv, requireHttps: boolean): string {
    const raw = env.APP_PUBLIC_URL?.trim();
    if (!raw) throw new ConfigError("APP_PUBLIC_URL", "is required");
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
