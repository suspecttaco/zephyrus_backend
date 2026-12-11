import { MemoryLoginAttemptStore } from "../../src/application/memory-login-attempt-store.js";
import { RefreshThrottle } from "../../src/application/refresh-throttle.js";
import { DEFAULT_SESSION_CONFIG } from "../../src/application/session-config.js";
import type { SessionConfig } from "../../src/application/session-config.js";
import type { SessionDependencies } from "../../src/presentation/app.js";
import { fakeClock } from "./auth-support.js";
import { startAuthTestApp } from "./auth-app-support.js";
import type { AuthTestApp } from "./auth-app-support.js";
import { sequentialTokens } from "./session-clock.js";
import { readJson } from "../helpers.js";

export const EMAIL = "ana@example.com";
export const PASSWORD = "Clave1234";
const NAME = "Ana";

export interface RefreshApp extends AuthTestApp {
    postJson: (path: string, body?: unknown, headers?: Record<string, string>) => Promise<Response>;
    signUp: (overrides?: Record<string, unknown>) => Promise<{ body: Record<string, unknown>; response: Response }>;
    signIn: (overrides?: Record<string, unknown>) => Promise<{ body: Record<string, unknown>; response: Response }>;
    refresh: (body?: unknown, headers?: Record<string, string>) => Promise<Response>;
    revoke: (body?: unknown, headers?: Record<string, string>) => Promise<Response>;
    logoutWith: (token: string, body?: unknown, headers?: Record<string, string>) => Promise<Response>;
}

export interface RefreshAppOptions {
    config?: Partial<SessionConfig>;
    rateLimit?: { maxAttempts: number; windowSeconds: number };
    deterministicTokens?: boolean;
    cookieSecure?: boolean;
    allowCredentials?: boolean;
    startOptions?: Parameters<typeof startAuthTestApp>[0];
}

export function cookieOf(response: Response): string[] {
    return response.headers.getSetCookie();
}

export function cookieValue(response: Response): string | undefined {
    const header = cookieOf(response).find(
        (line) => line.startsWith("zx_refresh=") && !line.startsWith("zx_refresh=;"),
    );
    return header?.slice("zx_refresh=".length, header.indexOf(";"));
}

export function withCookie(token: string): Record<string, string> {
    return { cookie: `zx_refresh=${token}` };
}

export async function startRefreshApp(options: RefreshAppOptions = {}): Promise<RefreshApp> {
    const clock = fakeClock();
    const app = await startAuthTestApp({
        ...options.startOptions,
        clock,
        sessions: {
            config: { ...DEFAULT_SESSION_CONFIG, ...options.config },
            ...(options.deterministicTokens ? { generate: sequentialTokens() } : {}),
            ...(options.rateLimit
                ? {
                      refreshThrottle: new RefreshThrottle(
                          new MemoryLoginAttemptStore(() => clock.now().getTime()),
                          options.rateLimit,
                      ),
                  }
                : {}),
            cookieSecure: options.cookieSecure ?? false,
            allowCredentials: options.allowCredentials ?? false,
        } satisfies SessionDependencies,
    });
    const postJson: RefreshApp["postJson"] = (path, body, headers = {}) =>
        fetch(`${app.baseURL}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json", ...headers },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    const credentials = (overrides: Record<string, unknown>) => ({
        email: EMAIL,
        password: PASSWORD,
        name: NAME,
        ...overrides,
    });
    const signUp: RefreshApp["signUp"] = async (overrides = {}) => {
        const response = await postJson("/api/v1/auth/register", credentials(overrides));
        return { response, body: response.status === 201 ? await readJson(response) : {} };
    };
    const signIn: RefreshApp["signIn"] = async (overrides = {}) => {
        const { name: _name, ...login } = credentials(overrides);
        const response = await postJson("/api/v1/auth/login", login);
        return { response, body: response.status === 200 ? await readJson(response) : {} };
    };
    return {
        ...app,
        postJson,
        signUp,
        signIn,
        refresh: (body, headers) => postJson("/api/v1/auth/refresh-token", body, headers),
        revoke: (body, headers) => postJson("/api/v1/auth/refresh-token/revoke", body, headers),
        logoutWith: (token, body, headers = {}) =>
            postJson("/api/v1/auth/logout", body, { authorization: `Bearer ${token}`, ...headers }),
    };
}
