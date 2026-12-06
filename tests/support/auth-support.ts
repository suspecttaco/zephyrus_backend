import { createHmac, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import type { Server } from "node:http";
import { inspect } from "node:util";
import express from "express";
import type { Express, Router } from "express";
import { MemoryTokenRevocationStore } from "../../src/application/memory-token-revocation-store.js";
import type { TokenRevocationStore } from "../../src/application/token-revocation-store.js";
import type { TokenService } from "../../src/application/token-service.js";
import type { LoginUser } from "../../src/application/use-cases/login-user.js";
import type { RegisterUser } from "../../src/application/use-cases/register-user.js";
import { User } from "../../src/domain/entities/user.js";
import { UserRole } from "../../src/domain/enums.js";
import type { IUserRepository } from "../../src/domain/repositories/user-repository.js";
import { Secret } from "../../src/infrastructure/security/jwt-config.js";
import type { JwtConfig } from "../../src/infrastructure/security/jwt-config.js";
import { createAuthenticate, getAuthenticatedContext } from "../../src/presentation/authenticate.js";
import { errorHandler, notFoundHandler } from "../../src/presentation/error-handlers.js";
import { noStore } from "../../src/presentation/http.js";
import { methodNotAllowed } from "../../src/presentation/method-not-allowed.js";
import { parseBody } from "../../src/presentation/request-validation.js";
import { createProtectedRouter, createPublicRouter } from "../../src/presentation/route-access.js";
import { loginSchema, registerSchema } from "../../src/presentation/schemas/auth-schemas.js";
import { serializeIssuedToken } from "../../src/presentation/serializers.js";

export const TEST_SECRET = "test-secret-0123456789-abcdefghijklmnop";
export const TEST_PREVIOUS_SECRET = "test-previous-0123456789-abcdefghijklmn";
export const TEST_START = new Date("2026-11-05T12:00:00.000Z");

export interface FakeClock {
    now: () => Date;
    advance: (seconds: number) => void;
    set: (date: Date) => void;
    seconds: () => number;
}

export function fakeClock(start: Date = TEST_START): FakeClock {
    let current = start.getTime();
    return {
        now: () => new Date(current),
        advance: (seconds) => {
            current += seconds * 1000;
        },
        set: (date) => {
            current = date.getTime();
        },
        seconds: () => Math.floor(current / 1000),
    };
}

export function testJwtConfig(overrides: Partial<JwtConfig> = {}): JwtConfig {
    return {
        secret: new Secret(TEST_SECRET),
        expiresInSeconds: 900,
        clockToleranceSeconds: 5,
        usingDevelopmentSecret: false,
        usingWeakSecret: false,
        ...overrides,
    };
}

export function b64url(input: string | Buffer): string {
    return Buffer.from(input).toString("base64url");
}

export type HmacHash = "sha256" | "sha384" | "sha512";

export function forgeToken(
    header: object | string,
    payload: object | string,
    secret: string | null = TEST_SECRET,
    hash: HmacHash = "sha256",
): string {
    const encode = (part: object | string): string => b64url(typeof part === "string" ? part : JSON.stringify(part));
    const signingInput = `${encode(header)}.${encode(payload)}`;
    const signature = secret === null ? "" : createHmac(hash, secret).update(signingInput).digest("base64url");
    return `${signingInput}.${signature}`;
}

export function validClaims(clock: FakeClock, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const iat = clock.seconds();
    return {
        sub: randomUUID(),
        iss: "zephyrus",
        aud: "zephyrus-api",
        iat,
        exp: iat + 900,
        jti: randomUUID(),
        ...overrides,
    };
}

export function tokenIdOf(token: string): string {
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as { jti: string };
    return claims.jti;
}

export const VALID_HEADER = { alg: "HS256", typ: "at+jwt" } as const;

export function makeUser(overrides: { id?: string; email?: string; role?: UserRole } = {}): User {
    return User.create({
        id: overrides.id ?? randomUUID(),
        email: overrides.email ?? `user-${randomUUID().slice(0, 8)}@example.test`,
        passwordHash: "not-a-real-hash",
        name: "Test User",
        role: overrides.role ?? UserRole.MEMBER,
    });
}

export interface AuthTestAppOptions {
    tokenService: TokenService;
    userRepository: Pick<IUserRepository, "findById">;
    loginUser?: LoginUser;
    registerUser?: RegisterUser;
    revocations?: Pick<TokenRevocationStore, "isRevoked">;
    configureProtected?: (router: Router) => void;
}

export function buildAuthTestApp(options: AuthTestAppOptions): Express {
    const { tokenService, userRepository, loginUser, registerUser } = options;
    const app = express();
    app.use(express.json());

    const publicRouter = createPublicRouter();
    publicRouter.get("/api/v1/test/public", (_req, res) => {
        res.status(200).json({ ok: true });
    });
    if (loginUser) {
        publicRouter.post("/api/v1/test/login", noStore, async (req, res) => {
            const user = await loginUser.execute(parseBody(loginSchema, req.body));
            const token = await tokenService.sign(user.id);
            res.status(200).json({ user, ...serializeIssuedToken(token) });
        });
    }
    if (registerUser) {
        publicRouter.post("/api/v1/test/register", noStore, async (req, res) => {
            const user = await registerUser.execute(parseBody(registerSchema, req.body));
            const token = await tokenService.sign(user.id);
            res.status(201).json({ user, ...serializeIssuedToken(token) });
        });
    }

    const protectedRouter = createProtectedRouter(
        createAuthenticate({
            tokenService,
            userRepository,
            revocations: options.revocations ?? new MemoryTokenRevocationStore(),
        }),
    );
    protectedRouter
        .route("/api/v1/test/me")
        .get((req, res) => {
            res.status(200).json(getAuthenticatedContext(req));
        })
        .all(methodNotAllowed("GET"));
    protectedRouter
        .route("/api/v1/test/things/:id")
        .get((_req, res) => {
            res.status(200).json({ ok: true });
        })
        .post((_req, res) => {
            res.status(201).json({ ok: true });
        })
        .put((_req, res) => {
            res.status(200).json({ ok: true });
        })
        .patch((_req, res) => {
            res.status(200).json({ ok: true });
        })
        .delete((_req, res) => {
            res.status(204).end();
        });
    options.configureProtected?.(protectedRouter);

    app.get("/api/test/unprotected-context", (req, res) => {
        res.status(200).json(getAuthenticatedContext(req));
    });

    app.use(publicRouter);
    app.use(protectedRouter);
    app.use(notFoundHandler);
    app.use(errorHandler);
    return app;
}

export interface RunningApp {
    baseURL: string;
    close: () => Promise<void>;
}

export async function serve(app: Express): Promise<RunningApp> {
    const server: Server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
        server.once("listening", () => {
            resolve();
        });
        server.once("error", reject);
    });
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("failed to bind test server");
    return {
        baseURL: `http://127.0.0.1:${String(address.port)}`,
        close: () =>
            new Promise<void>((resolve, reject) => {
                server.close((error) => {
                    if (error) reject(error);
                    else resolve();
                });
            }),
    };
}

export interface ConsoleCapture {
    output: () => string;
    restore: () => void;
}

export function captureConsole(): ConsoleCapture {
    const methods = ["log", "info", "warn", "error", "debug"] as const;
    const original = {
        log: console.log.bind(console),
        info: console.info.bind(console),
        warn: console.warn.bind(console),
        error: console.error.bind(console),
        debug: console.debug.bind(console),
    };
    const lines: string[] = [];
    for (const method of methods) {
        console[method] = (...args: unknown[]): void => {
            lines.push(args.map((arg) => (typeof arg === "string" ? arg : inspect(arg, { depth: 6 }))).join(" "));
        };
    }
    return {
        output: () => lines.join("\n"),
        restore: () => {
            for (const method of methods) console[method] = original[method];
        },
    };
}

export interface RawResponse {
    status: number;
    headers: Record<string, string | string[] | undefined>;
    text: string;
}

export interface RawRequestOptions {
    method?: string;
    path: string;
    headers?: Record<string, string | string[]>;
    body?: string;
}

// fetch normaliza y combina cabeceras (recorta espacios, une duplicadas); http.request las envía tal cual.
export function rawRequest(baseURL: string, options: RawRequestOptions): Promise<RawResponse> {
    return new Promise((resolve, reject) => {
        const request = httpRequest(
            new URL(options.path, baseURL),
            { method: options.method ?? "GET", headers: options.headers },
            (response) => {
                const chunks: Buffer[] = [];
                response.on("data", (chunk: Buffer) => chunks.push(chunk));
                response.on("end", () => {
                    resolve({
                        status: response.statusCode ?? 0,
                        headers: response.headers,
                        text: Buffer.concat(chunks).toString("utf8"),
                    });
                });
            },
        );
        request.on("error", reject);
        request.end(options.body);
    });
}

export function fingerprint(response: RawResponse): string {
    const headers = Object.entries(response.headers)
        .filter(
            ([name]) => name !== "date" && name !== "connection" && name !== "keep-alive" && name !== "x-request-id",
        )
        .sort(([a], [b]) => a.localeCompare(b));
    return JSON.stringify({ status: response.status, headers, text: response.text });
}

export class StubUserRepository implements Pick<IUserRepository, "findById"> {
    readonly users = new Map<string, User>();
    readonly calls: string[] = [];
    failWith: Error | undefined;

    add(user: User): User {
        this.users.set(user.id, user);
        return user;
    }

    findById(id: string): Promise<User | null> {
        this.calls.push(id);
        if (this.failWith) return Promise.reject(this.failWith);
        return Promise.resolve(this.users.get(id) ?? null);
    }
}
