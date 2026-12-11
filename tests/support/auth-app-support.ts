import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { fakeClock, testJwtConfig } from "./auth-support.js";
import type { FakeClock } from "./auth-support.js";
import { fastPasswordHasher, spyHasher } from "./hasher-support.js";
import type { SpyHasher } from "./hasher-support.js";
import { createMemoryRepositories, startTestAppWith } from "../helpers.js";
import type { MemoryRepositories, TestApp } from "../helpers.js";
import type { LoginThrottle } from "../../src/application/login-throttle.js";
import type { AppDependencies, SessionDependencies } from "../../src/presentation/app.js";
import type { TokenRevocationStore } from "../../src/application/token-revocation-store.js";
import type { PasswordHasher } from "../../src/application/password-hasher.js";

export interface AuthTestApp extends TestApp {
    clock: FakeClock;
    hasher: SpyHasher;
    repos: MemoryRepositories;
    post: (path: string, body: unknown) => Promise<Response>;
    register: (body: unknown) => Promise<Response>;
    login: (body: unknown) => Promise<Response>;
    me: (token: string) => Promise<Response>;
    logout: (token: string, init?: RequestInit) => Promise<Response>;
}

export async function startAuthTestApp(
    options: {
        repos?: MemoryRepositories;
        hasher?: PasswordHasher;
        loginThrottle?: LoginThrottle;
        tokenRevocations?: TokenRevocationStore;
        jwtClockToleranceSeconds?: number;
        sessions?: SessionDependencies;
        clock?: FakeClock;
        overrides?: Partial<AppDependencies>;
    } = {},
): Promise<AuthTestApp> {
    const repos = options.repos ?? createMemoryRepositories();
    const clock = options.clock ?? fakeClock();
    const hasher = spyHasher(options.hasher ?? fastPasswordHasher());
    const app = await startTestAppWith(repos, {
        requestLogging: false,
        auth: {
            userRepository: repos.userRepository,
            passwordHasher: hasher,
            tokenService: createJwtTokenService(testJwtConfig(), { now: clock.now }),
            ...(options.loginThrottle && { loginThrottle: options.loginThrottle }),
            ...(options.tokenRevocations && { tokenRevocations: options.tokenRevocations }),
            ...(options.jwtClockToleranceSeconds !== undefined && {
                jwtClockToleranceSeconds: options.jwtClockToleranceSeconds,
            }),
            now: clock.now,
            ...(options.sessions && { sessions: options.sessions }),
        },
        ...options.overrides,
    });
    const post = (path: string, body: unknown): Promise<Response> =>
        fetch(`${app.baseURL}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });
    return {
        ...app,
        clock,
        hasher,
        repos,
        post,
        register: (body) => post("/api/v1/auth/register", body),
        login: (body) => post("/api/v1/auth/login", body),
        logout: (token, init = {}) =>
            fetch(`${app.baseURL}/api/v1/auth/logout`, {
                method: "POST",
                ...init,
                headers: { authorization: `Bearer ${token}`, ...(init.headers as Record<string, string> | undefined) },
            }),
        me: (token) => fetch(`${app.baseURL}/api/v1/auth/me`, { headers: { authorization: `Bearer ${token}` } }),
    };
}
