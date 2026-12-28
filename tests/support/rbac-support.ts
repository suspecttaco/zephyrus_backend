import type { Express } from "express";
import type { User } from "../../src/domain/entities/user.js";
import type { UserRole } from "../../src/domain/enums.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import type { AppDependencies } from "../../src/presentation/app.js";
import { isAuthorizationGuard } from "../../src/presentation/authorization.js";
import { fakeClock, makeUser, testJwtConfig } from "./auth-support.js";
import { fastPasswordHasher } from "./hasher-support.js";
import { createMemoryRepositories, startTestAppWith } from "../helpers.js";
import type { MemoryRepositories, TestApp } from "../helpers.js";

interface RouteLayerLike {
    method?: string;
    handle: unknown;
}

interface StackLayerLike {
    route?: { path: string; stack: RouteLayerLike[] };
    handle?: { stack?: StackLayerLike[] };
}

export interface CollectedRoute {
    path: string;
    handlers: { method: string | undefined; handler: unknown }[];
}

export const PUBLIC_V1_PATHS = [
    "/api/v1/health",
    "/api/v1/items",
    "/api/v1/auth/register",
    "/api/v1/auth/login",
    "/api/v1/auth/refresh-token",
    "/api/v1/auth/refresh-token/revoke",
    "/api/v1/auth/email-change/cancel",
    "/api/v1/auth/email-change/confirm",
    "/api/v1/auth/email-verification/confirm",
    "/api/v1/auth/password-recovery",
    "/api/v1/auth/password-recovery/confirm",
    "/api/v1/auth/providers",
    "/api/v1/auth/google/start",
    "/api/v1/auth/google/callback",
] as const;

const METHODS = ["get", "post", "put", "patch", "delete"] as const;

export function collectRoutes(app: Express): CollectedRoute[] {
    const root = (app as unknown as { router: { stack: StackLayerLike[] } }).router.stack;
    const routes: CollectedRoute[] = [];
    const visit = (stack: StackLayerLike[]): void => {
        for (const layer of stack) {
            if (layer.route) {
                routes.push({
                    path: layer.route.path,
                    handlers: layer.route.stack.map((entry) => ({ method: entry.method, handler: entry.handle })),
                });
            } else if (layer.handle?.stack) {
                visit(layer.handle.stack);
            }
        }
    };
    visit(root);
    return routes;
}

export function findPolicyViolations(routes: CollectedRoute[], publicPaths: readonly string[]): string[] {
    const violations: string[] = [];
    const v1 = routes.filter((route) => route.path.startsWith("/api/v1"));
    for (const route of v1) {
        const isPublic = publicPaths.includes(route.path);
        if (isPublic) {
            if (route.handlers.some((entry) => isAuthorizationGuard(entry.handler))) {
                violations.push(`${route.path}: una ruta pública no debe llevar guardia de autorización`);
            }
            continue;
        }
        for (const method of METHODS) {
            const first = route.handlers.find((entry) => entry.method === undefined || entry.method === method);
            if (first && !isAuthorizationGuard(first.handler)) {
                violations.push(`${method.toUpperCase()} ${route.path}: sin guardia como primer manejador`);
            }
        }
    }
    for (const path of publicPaths) {
        if (!v1.some((route) => route.path === path)) violations.push(`${path}: ruta pública declarada que no existe`);
    }
    return violations;
}

export interface RbacApp extends TestApp {
    repos: MemoryRepositories;
    addUser: (role: UserRole, email?: string) => Promise<User>;
    tokenOf: (user: User) => Promise<string>;
    send: (
        method: string,
        path: string,
        options?: { token?: string; body?: unknown; rawBody?: string; headers?: Record<string, string> },
    ) => Promise<Response>;
}

export type AppOverrides = Partial<AppDependencies> | ((repos: MemoryRepositories) => Partial<AppDependencies>);

export async function startRbacApp(overrides: AppOverrides = {}): Promise<RbacApp> {
    const repos = createMemoryRepositories();
    const clock = fakeClock();
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: clock.now });
    const app = await startTestAppWith(repos, {
        requestLogging: false,
        auth: {
            userRepository: repos.userRepository,
            passwordHasher: fastPasswordHasher(),
            tokenService,
            now: clock.now,
        },
        ...(typeof overrides === "function" ? overrides(repos) : overrides),
    });
    return {
        ...app,
        repos,
        addUser: async (role, email) => {
            const user = makeUser({ role, email });
            await repos.userRepository.save(user);
            return user;
        },
        tokenOf: async (user) => (await tokenService.sign(user.id)).accessToken,
        send: (method, path, options = {}) =>
            fetch(`${app.baseURL}${path}`, {
                method,
                headers: {
                    ...options.headers,
                    ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
                    ...(options.body !== undefined || options.rawBody !== undefined
                        ? { "content-type": "application/json" }
                        : {}),
                },
                body: options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
            }),
    };
}
