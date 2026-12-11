import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import express from "express";
import { MemoryTokenRevocationStore } from "../src/application/memory-token-revocation-store.js";
import type { AuthenticatedContext } from "../src/application/request-context.js";
import { LoginUser } from "../src/application/use-cases/login-user.js";
import { RegisterUser } from "../src/application/use-cases/register-user.js";
import { UserRole } from "../src/domain/enums.js";
import {
    DomainValidationError,
    EmailAlreadyRegisteredError,
    InvalidCredentialsError,
    NotFoundError,
    PersistenceUnavailableError,
    UnauthenticatedError,
} from "../src/domain/errors.js";
import { InMemoryUserRepository } from "../src/infrastructure/memory/in-memory-user-repository.js";
import { createJwtTokenService } from "../src/infrastructure/security/jose-token-service.js";
import { Secret, loadJwtConfig } from "../src/infrastructure/security/jwt-config.js";
import {
    createAuthenticate,
    extractBearerToken,
    getAuthenticatedContext,
    normalizeIp,
} from "../src/presentation/authenticate.js";
import { errorHandler } from "../src/presentation/error-handlers.js";
import { ERROR_MESSAGES } from "../src/presentation/http.js";
import { serializeIssuedToken } from "../src/presentation/serializers.js";
import { startTestApp } from "./helpers.js";
import {
    StubUserRepository,
    TEST_PREVIOUS_SECRET,
    TEST_SECRET,
    VALID_HEADER,
    buildAuthTestApp,
    captureConsole,
    fakeClock,
    fingerprint,
    forgeToken,
    makeUser,
    rawRequest,
    serve,
    testJwtConfig,
    validClaims,
} from "./support/auth-support.js";
import type { RawResponse, RunningApp } from "./support/auth-support.js";
import { fastPasswordHasher } from "./support/hasher-support.js";

const UNAUTHORIZED_BODY = { error: { code: "unauthorized", message: ERROR_MESSAGES.unauthorized } };
const ME = "/api/v1/test/me";

const clock = fakeClock();
const users = new StubUserRepository();
const service = createJwtTokenService(testJwtConfig({ previousSecret: new Secret(TEST_PREVIOUS_SECRET) }), {
    now: clock.now,
});
let running: RunningApp;

before(async () => {
    running = await serve(buildAuthTestApp({ tokenService: service, userRepository: users }));
});

after(async () => {
    await running.close();
});

afterEach(() => {
    users.users.clear();
    users.calls.length = 0;
    users.failWith = undefined;
    clock.set(new Date("2026-11-05T12:00:00.000Z"));
});

function get(path: string, headers: Record<string, string | string[]> = {}): Promise<RawResponse> {
    return rawRequest(running.baseURL, { path, headers });
}

function bearer(token: string): Record<string, string> {
    return { Authorization: `Bearer ${token}` };
}

function json(response: RawResponse): unknown {
    return JSON.parse(response.text);
}

async function tokenFor(userId: string): Promise<string> {
    return (await service.sign(userId)).accessToken;
}

void test("errorHandler añade WWW-Authenticate: Bearer solo a los 401", async () => {
    const app = express();
    const failures: [string, Error][] = [
        ["unauthenticated", new UnauthenticatedError("x")],
        ["credentials", new InvalidCredentialsError("x")],
        ["not-found", new NotFoundError("x")],
        ["conflict", new EmailAlreadyRegisteredError("x")],
        ["validation", new DomainValidationError("x")],
        ["unavailable", new PersistenceUnavailableError("x")],
        ["internal", new Error("boom")],
    ];
    for (const [name, error] of failures) {
        app.get(`/${name}`, (_req, _res, next) => {
            next(error);
        });
    }
    app.use(errorHandler);
    const local = await serve(app);
    const capture = captureConsole();
    try {
        const expected: Record<string, number> = {
            unauthenticated: 401,
            credentials: 401,
            "not-found": 404,
            conflict: 409,
            validation: 400,
            unavailable: 503,
            internal: 500,
        };
        for (const [name, status] of Object.entries(expected)) {
            const response = await rawRequest(local.baseURL, { path: `/${name}` });
            assert.equal(response.status, status, name);
            assert.equal(response.headers["www-authenticate"], status === 401 ? "Bearer" : undefined, name);
        }
        const unauthenticated = await rawRequest(local.baseURL, { path: "/unauthenticated" });
        assert.deepEqual(json(unauthenticated), UNAUTHORIZED_BODY);
        const credentials = await rawRequest(local.baseURL, { path: "/credentials" });
        assert.deepEqual(json(credentials), UNAUTHORIZED_BODY);
    } finally {
        capture.restore();
        await local.close();
    }
});

void test("un token válido de un usuario existente da 200 con el contexto de la base", async () => {
    const user = users.add(makeUser({ role: UserRole.HOUSEHOLD_ADMIN }));
    const response = await get(ME, bearer(await tokenFor(user.id)));
    assert.equal(response.status, 200);
    assert.deepEqual(json(response), { ownerUserId: user.id, role: "HOUSEHOLD_ADMIN", ipAddress: "127.0.0.1" });
    assert.deepEqual(users.calls, [user.id]);
});

void test("el esquema Bearer no distingue mayúsculas y admite varios espacios", async () => {
    const user = users.add(makeUser());
    const token = await tokenFor(user.id);
    for (const scheme of ["bearer", "BEARER", "BeArEr", "Bearer"]) {
        assert.equal((await get(ME, { Authorization: `${scheme} ${token}` })).status, 200, scheme);
    }
    assert.equal((await get(ME, { Authorization: `Bearer     ${token}` })).status, 200);
});

void test("toda forma de credencial inválida da el mismo 401, byte a byte", async () => {
    const user = users.add(makeUser());
    const valid = await tokenFor(user.id);
    const [validHeader, validPayload, validSignature] = valid.split(".");
    const claims = validClaims(clock, { sub: user.id });
    const forged = (header: object, overrides: Record<string, unknown> = {}, secret: string | null = TEST_SECRET) =>
        forgeToken(header, { ...claims, ...overrides }, secret);

    const cases: [string, Record<string, string | string[]>][] = [
        ["sin cabecera", {}],
        ["cabecera vacía", { Authorization: "" }],
        ["Basic", { Authorization: "Basic abc" }],
        ["Token", { Authorization: `Token ${valid}` }],
        ["Bearer sin token", { Authorization: "Bearer" }],
        ["Bearer con espacio final", { Authorization: "Bearer " }],
        ["Bearer pegado al token", { Authorization: `Bearer${valid}` }],
        ["Bearer a b", { Authorization: "Bearer a b" }],
        ["dos esquemas en un valor", { Authorization: `Bearer ${valid}, Bearer ${valid}` }],
        ["tabulador", { Authorization: `Bearer\t${valid}` }],
        ["dos cabeceras válidas", { Authorization: [`Bearer ${valid}`, `Bearer ${valid}`] }],
        ["válida y basura", { Authorization: [`Bearer ${valid}`, "Bearer basura"] }],
        ["cabecera demasiado larga", { Authorization: `Bearer ${"a".repeat(1100)}` }],
        ["firma manipulada", bearer(`${validHeader}.${validPayload}.${validSignature.slice(0, -4)}AAAA`)],
        ["alg none", bearer(forged({ alg: "none", typ: "at+jwt" }, {}, null))],
        ["otro secreto", bearer(forged(VALID_HEADER, {}, "other-secret-0123456789-abcdefghijklmnopq"))],
        ["sub inexistente", bearer(forged(VALID_HEADER, { sub: randomUUID() }))],
        ["sub no UUID", bearer(forged(VALID_HEADER, { sub: "admin" }))],
        ["typ erróneo", bearer(forged({ alg: "HS256", typ: "JWT" }))],
        ["expirado", bearer(forged(VALID_HEADER, { iat: clock.seconds() - 2000, exp: clock.seconds() - 1000 }))],
    ];

    const reference = await get(ME);
    assert.equal(reference.status, 401);
    assert.deepEqual(json(reference), UNAUTHORIZED_BODY);
    assert.equal(reference.headers["www-authenticate"], "Bearer");

    for (const [label, headers] of cases) {
        const response = await get(ME, headers);
        assert.equal(response.status, 401, label);
        assert.equal(fingerprint(response), fingerprint(reference), label);
    }
});

void test("el token expirado tras avanzar el reloj da el mismo 401", async () => {
    const user = users.add(makeUser());
    const token = await tokenFor(user.id);
    const reference = await get(ME);
    assert.equal((await get(ME, bearer(token))).status, 200);
    clock.advance(905);
    const response = await get(ME, bearer(token));
    assert.equal(fingerprint(response), fingerprint(reference));
});

void test("un token válido solo en la query o solo en el cuerpo da 401", async () => {
    const user = users.add(makeUser());
    const token = await tokenFor(user.id);
    const reference = await get(ME);
    const inQuery = await get(`${ME}?access_token=${token}`);
    assert.equal(fingerprint(inQuery), fingerprint(reference));
    const inBody = await rawRequest(running.baseURL, {
        method: "POST",
        path: `/api/v1/test/things/${randomUUID()}`,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ access_token: token, accessToken: token }),
    });
    assert.equal(inBody.status, 401);
    const inCookie = await get(ME, { Cookie: `access_token=${token}` });
    assert.equal(fingerprint(inCookie), fingerprint(reference));
    assert.deepEqual(users.calls, []);
});

void test("findById se llama una vez con token válido y nunca con token inválido", async () => {
    const user = users.add(makeUser());
    const token = await tokenFor(user.id);
    await get(ME, bearer(`${token.slice(0, -4)}AAAA`));
    await get(ME, bearer(forgeToken(VALID_HEADER, validClaims(clock, { sub: "admin" }))));
    await get(ME);
    assert.deepEqual(users.calls, []);
    assert.equal((await get(ME, bearer(token))).status, 200);
    assert.deepEqual(users.calls, [user.id]);
});

void test("un usuario eliminado tras emitir el token da 401 en la petición siguiente", async () => {
    const user = users.add(makeUser());
    const token = await tokenFor(user.id);
    assert.equal((await get(ME, bearer(token))).status, 200);
    users.users.delete(user.id);
    const response = await get(ME, bearer(token));
    assert.equal(response.status, 401);
    assert.deepEqual(json(response), UNAUTHORIZED_BODY);
    assert.deepEqual(users.calls, [user.id, user.id]);
});

void test("el rol sale de la base en cada petición, no del token", async () => {
    const user = users.add(makeUser({ role: UserRole.MEMBER }));
    const token = await tokenFor(user.id);
    assert.deepEqual(json(await get(ME, bearer(token))), {
        ownerUserId: user.id,
        role: "MEMBER",
        ipAddress: "127.0.0.1",
    });
    users.add(makeUser({ id: user.id, email: user.email.toString(), role: UserRole.HOUSEHOLD_ADMIN }));
    assert.deepEqual(json(await get(ME, bearer(token))), {
        ownerUserId: user.id,
        role: "HOUSEHOLD_ADMIN",
        ipAddress: "127.0.0.1",
    });
    users.add(makeUser({ id: user.id, email: user.email.toString(), role: UserRole.MEMBER }));
    assert.deepEqual(json(await get(ME, bearer(token))), {
        ownerUserId: user.id,
        role: "MEMBER",
        ipAddress: "127.0.0.1",
    });
});

void test("un claim role HOUSEHOLD_ADMIN forjado para un Miembro sigue viendo MEMBER", async () => {
    const user = users.add(makeUser({ role: UserRole.MEMBER }));
    const token = forgeToken(VALID_HEADER, validClaims(clock, { sub: user.id, role: "HOUSEHOLD_ADMIN" }));
    assert.deepEqual(json(await get(ME, bearer(token))), {
        ownerUserId: user.id,
        role: "MEMBER",
        ipAddress: "127.0.0.1",
    });
});

void test("el token de un usuario no da acceso al contexto de otro", async () => {
    const alice = users.add(makeUser({ role: UserRole.HOUSEHOLD_ADMIN }));
    const bob = users.add(makeUser({ role: UserRole.MEMBER }));
    assert.deepEqual(json(await get(ME, bearer(await tokenFor(bob.id)))), {
        ownerUserId: bob.id,
        role: "MEMBER",
        ipAddress: "127.0.0.1",
    });
    assert.deepEqual(json(await get(ME, bearer(await tokenFor(alice.id)))), {
        ownerUserId: alice.id,
        role: "HOUSEHOLD_ADMIN",
        ipAddress: "127.0.0.1",
    });
});

void test("si la base no está disponible la respuesta es 503, nunca 401", async () => {
    const user = users.add(makeUser());
    const token = await tokenFor(user.id);
    users.failWith = new PersistenceUnavailableError("db down");
    const capture = captureConsole();
    const response = await get(ME, bearer(token)).finally(() => {
        capture.restore();
    });
    assert.equal(response.status, 503);
    assert.deepEqual(json(response), {
        error: { code: "service_unavailable", message: ERROR_MESSAGES.service_unavailable },
    });
    assert.equal(response.headers["www-authenticate"], undefined);
});

void test("un error inesperado de la base es un 500 opaco", async () => {
    const user = users.add(makeUser());
    const token = await tokenFor(user.id);
    users.failWith = new Error("secret connection string");
    const capture = captureConsole();
    try {
        const response = await get(ME, bearer(token));
        assert.equal(response.status, 500);
        assert.ok(!response.text.includes("secret"));
        assert.equal(response.headers["www-authenticate"], undefined);
    } finally {
        capture.restore();
    }
});

void test("getAuthenticatedContext sin pasar por authenticate falla cerrada con 401", async () => {
    const response = await get("/api/test/unprotected-context");
    assert.equal(response.status, 401);
    assert.deepEqual(json(response), UNAUTHORIZED_BODY);
    assert.throws(() => getAuthenticatedContext({} as Request), UnauthenticatedError);
});

void test("el contexto es inmutable y solo lo entrega getAuthenticatedContext", async () => {
    const user = users.add(makeUser({ role: UserRole.HOUSEHOLD_ADMIN }));
    const token = await tokenFor(user.id);
    const request = { headersDistinct: { authorization: [`Bearer ${token}`] } } as unknown as Request;
    const authenticate = createAuthenticate({
        tokenService: service,
        userRepository: users,
        revocations: new MemoryTokenRevocationStore(),
    });
    await new Promise<void>((resolve, reject) => {
        void authenticate(request, {} as Response, (error?: unknown) => {
            if (error) reject(error instanceof Error ? error : new Error("authenticate failed"));
            else resolve();
        });
    });
    const context: AuthenticatedContext = getAuthenticatedContext(request);
    assert.equal(Object.isFrozen(context), true);
    assert.deepEqual(context, { ownerUserId: user.id, role: UserRole.HOUSEHOLD_ADMIN, ipAddress: null });
    assert.deepEqual(
        Object.keys(request).filter((key) => key.toLowerCase().includes("context")),
        [],
    );
});

void test("extractBearerToken devuelve solo el token y rechaza lo demás", () => {
    const token = forgeToken(VALID_HEADER, validClaims(clock));
    const req = (authorization: string[] | undefined) =>
        ({ headersDistinct: authorization ? { authorization } : {} }) as unknown as Request;
    assert.equal(extractBearerToken(req([`Bearer ${token}`])), token);
    assert.equal(extractBearerToken(req([`bearer   ${token}`])), token);
    for (const bad of [undefined, [], [""], [`Bearer ${token}`, `Bearer ${token}`], [`Bearer ${token} `], ["Bearer"]]) {
        assert.throws(() => extractBearerToken(req(bad)), UnauthenticatedError);
    }
});

void test("sin fugas en consola, cuerpos, cabeceras ni errores durante la matriz de fallos y aciertos", async () => {
    const user = users.add(makeUser());
    const token = await tokenFor(user.id);
    const stranger = randomUUID();
    const tokens = [
        token,
        forgeToken(VALID_HEADER, validClaims(clock, { sub: stranger }), TEST_SECRET),
        forgeToken(VALID_HEADER, validClaims(clock, { sub: stranger }), TEST_PREVIOUS_SECRET),
        forgeToken(VALID_HEADER, validClaims(clock, { sub: stranger }), "other-secret-0123456789-abcdefghijklmnopq"),
        `${token.slice(0, -4)}AAAA`,
        forgeToken({ alg: "none", typ: "at+jwt" }, validClaims(clock, { sub: stranger }), null),
    ];
    const sentinels = [...tokens, TEST_SECRET, TEST_PREVIOUS_SECRET, user.id, stranger];

    const forwarded: unknown[] = [];
    const authenticate = createAuthenticate({
        tokenService: service,
        userRepository: users,
        revocations: new MemoryTokenRevocationStore(),
    });
    const capture = captureConsole();
    try {
        const responses: RawResponse[] = [];
        for (const candidate of tokens) {
            responses.push(await get(ME, bearer(candidate)));
            await authenticate(
                { headersDistinct: { authorization: [`Bearer ${candidate}`] } } as unknown as Request,
                {} as Response,
                (error?: unknown) => forwarded.push(error),
            );
        }
        responses.push(await get(ME));
        const consoleOutput = capture.output();
        for (const sentinel of sentinels) assert.ok(!consoleOutput.includes(sentinel), "consola");
        for (const word of ["invalid", "expired", "signature"]) assert.ok(!consoleOutput.includes(word), word);
        for (const response of responses.filter((candidate) => candidate.status === 401)) {
            const everything = response.text + JSON.stringify(response.headers);
            for (const sentinel of sentinels) assert.ok(!everything.includes(sentinel), "respuesta");
            for (const word of ["expired", "signature", "details"]) assert.ok(!everything.includes(word), word);
        }
    } finally {
        capture.restore();
    }
    const errors = forwarded.filter((value) => value !== undefined);
    assert.equal(errors.length, tokens.length - 1);
    for (const error of errors) {
        assert.ok(error instanceof UnauthenticatedError);
        assert.equal(error.message, "unauthenticated");
        const rendered = `${error.message}${error.stack ?? ""}${JSON.stringify(error)}`;
        for (const sentinel of sentinels) assert.ok(!rendered.includes(sentinel), "error");
    }
});

void test("register y login emiten un token que abre la ruta protegida con el rol del usuario", async () => {
    const repository = new InMemoryUserRepository();
    const hasher = fastPasswordHasher();
    const config = loadJwtConfig({ JWT_SECRET: TEST_SECRET, JWT_EXPIRES_IN: "15m" });
    const issuer = createJwtTokenService(config, { now: clock.now });
    const local = await serve(
        buildAuthTestApp({
            tokenService: issuer,
            userRepository: repository,
            loginUser: new LoginUser(repository, hasher),
            registerUser: new RegisterUser(repository, hasher),
        }),
    );
    const post = (path: string, body: unknown) =>
        rawRequest(local.baseURL, {
            method: "POST",
            path,
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });
    const credentials = { email: "ana@example.test", password: "Contrasena123", name: "Ana" };
    try {
        const registered = await post("/api/v1/test/register", credentials);
        assert.equal(registered.status, 201);
        const registeredBody = json(registered) as Record<string, unknown>;
        assert.deepEqual(Object.keys(registeredBody).sort(), ["accessToken", "expiresIn", "tokenType", "user"]);
        assert.equal(registeredBody.tokenType, "Bearer");
        assert.equal(registeredBody.expiresIn, 900);
        assert.equal(registered.headers["cache-control"], "no-store");
        assert.equal(registered.headers.pragma, "no-cache");
        assert.ok(!("passwordHash" in (registeredBody.user as object)));
        assert.ok(!registered.text.includes("$2b$"));
        const registeredUser = registeredBody.user as { id: string };
        const viaRegister = await rawRequest(local.baseURL, {
            path: ME,
            headers: bearer(String(registeredBody.accessToken)),
        });
        assert.deepEqual(json(viaRegister), { ownerUserId: registeredUser.id, role: "MEMBER", ipAddress: "127.0.0.1" });

        const loggedIn = await post("/api/v1/test/login", { email: credentials.email, password: credentials.password });
        assert.equal(loggedIn.status, 200);
        const loginBody = json(loggedIn) as Record<string, unknown>;
        assert.deepEqual(Object.keys(loginBody).sort(), ["accessToken", "expiresIn", "tokenType", "user"]);
        assert.equal(loggedIn.headers["cache-control"], "no-store");
        assert.equal(loggedIn.headers.pragma, "no-cache");
        assert.ok(!("passwordHash" in (loginBody.user as object)));
        const viaLogin = await rawRequest(local.baseURL, { path: ME, headers: bearer(String(loginBody.accessToken)) });
        assert.deepEqual(json(viaLogin), { ownerUserId: registeredUser.id, role: "MEMBER", ipAddress: "127.0.0.1" });

        const wrongPassword = await post("/api/v1/test/login", { email: credentials.email, password: "Equivocada123" });
        const unknownEmail = await post("/api/v1/test/login", {
            email: "nadie@example.test",
            password: "Equivocada123",
        });
        assert.equal(wrongPassword.status, 401);
        assert.equal(wrongPassword.headers["www-authenticate"], "Bearer");
        assert.equal(fingerprint(wrongPassword), fingerprint(unknownEmail));
        assert.deepEqual(json(wrongPassword), UNAUTHORIZED_BODY);
        assert.ok(!wrongPassword.text.includes("accessToken"));
    } finally {
        await local.close();
    }
});

void test("serializeIssuedToken devuelve solo accessToken, tokenType y expiresIn", () => {
    const serialized = serializeIssuedToken({
        accessToken: "a.b.c",
        tokenId: randomUUID(),
        tokenType: "Bearer",
        expiresIn: 60,
        expiresAt: new Date(),
        extra: "no",
    } as Parameters<typeof serializeIssuedToken>[0]);
    assert.deepEqual(serialized, { accessToken: "a.b.c", tokenType: "Bearer", expiresIn: 60 });
});

async function preflight(baseURL: string, origin: string): Promise<RawResponse> {
    return rawRequest(baseURL, {
        method: "OPTIONS",
        path: "/api/v1/users/me",
        headers: {
            Origin: origin,
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization",
        },
    });
}

void test("el preflight del origen permitido admite authorization sin token y sin credentials", async () => {
    const app = await startTestApp();
    try {
        const allowed = await preflight(app.baseURL, "http://localhost:3000");
        assert.equal(allowed.status, 204);
        assert.equal(allowed.headers["access-control-allow-origin"], "http://localhost:3000");
        assert.match(String(allowed.headers["access-control-allow-headers"]), /authorization/i);
        assert.equal(allowed.headers["access-control-allow-credentials"], undefined);

        const foreign = await preflight(app.baseURL, "http://evil.test");
        const corsHeaders = Object.keys(foreign.headers).filter((name) => name.startsWith("access-control-"));
        assert.deepEqual(corsHeaders, []);
    } finally {
        await app.close();
    }
});

void test("la app real expone las rutas de autenticación de autenticación", async () => {
    const app = await startTestApp();
    try {
        for (const [method, path, status] of [
            ["POST", "/api/v1/auth/login", 400],
            ["POST", "/api/v1/auth/register", 400],
            ["GET", "/api/v1/auth/me", 401],
        ] as const) {
            const response = await rawRequest(app.baseURL, { method, path });
            assert.equal(response.status, status, `${method} ${path}`);
            assert.equal(response.headers["www-authenticate"], status === 401 ? "Bearer" : undefined);
        }
    } finally {
        await app.close();
    }
});

void test("normalizeIp quita el prefijo IPv4-mapeado, recorta a 45 caracteres y usa null sin dirección", () => {
    assert.equal(normalizeIp("::ffff:10.1.2.3"), "10.1.2.3");
    assert.equal(normalizeIp("::FFFF:192.168.0.1"), "192.168.0.1");
    assert.equal(normalizeIp("::1"), "::1");
    assert.equal(normalizeIp("2001:db8::1"), "2001:db8::1");
    assert.equal(normalizeIp(undefined), null);
    assert.equal(normalizeIp(""), null);
    assert.equal(normalizeIp("a".repeat(60))?.length, 45);
});

void test("el contexto lleva la IP de req.ip normalizada", async () => {
    const user = users.add(makeUser());
    const request = {
        headersDistinct: { authorization: [`Bearer ${await tokenFor(user.id)}`] },
        ip: "::ffff:203.0.113.9",
    } as unknown as Request;
    const authenticate = createAuthenticate({
        tokenService: service,
        userRepository: users,
        revocations: new MemoryTokenRevocationStore(),
    });
    await new Promise<void>((resolve, reject) => {
        void authenticate(request, {} as Response, (error?: unknown) => {
            if (error) reject(error instanceof Error ? error : new Error("authenticate failed"));
            else resolve();
        });
    });
    assert.equal(getAuthenticatedContext(request).ipAddress, "203.0.113.9");
});
