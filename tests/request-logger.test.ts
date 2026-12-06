import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { captureConsole, fakeClock, makeUser, testJwtConfig } from "./support/auth-support.js";
import { ExplodingAccountRepository, createMemoryRepositories, startTestApp, startTestAppWith } from "./helpers.js";
import { UnprocessableEntityError } from "../src/domain/errors.js";
import type { Account } from "../src/domain/entities/account.js";
import { InMemoryAccountRepository } from "../src/infrastructure/memory/in-memory-account-repository.js";
import { createJwtTokenService } from "../src/infrastructure/security/jose-token-service.js";
import { fastPasswordHasher } from "./support/hasher-support.js";

function requestLines(output: string): Record<string, unknown>[] {
    return output
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((entry) => entry.event === "http_request");
}

void test("cada petición deja una línea JSON con método, ruta, estado y duración, sin query ni cuerpo", async () => {
    const app = await startTestApp();
    const capture = captureConsole();
    try {
        const response = await fetch(`${app.baseURL}/api/v1/health?email=ana@example.test`);
        await response.arrayBuffer();
        await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
        capture.restore();
        await app.close();
    }
    const [entry] = requestLines(capture.output());
    assert.equal(entry.method, "GET");
    assert.equal(entry.path, "/api/v1/health");
    assert.equal(entry.status, 200);
    assert.equal(typeof entry.durationMs, "number");
    assert.match(String(entry.at), /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(entry.userId, undefined);
    assert.doesNotMatch(capture.output(), /ana@example\.test/);
});

void test("la línea incluye el usuario autenticado y el estado de las respuestas de error", async () => {
    const repos = createMemoryRepositories();
    const tokenService = createJwtTokenService(testJwtConfig(), { now: fakeClock().now });
    const user = makeUser({ role: UserRole.MEMBER, email: "log@example.test" });
    await repos.userRepository.save(user);
    const token = (await tokenService.sign(user.id)).accessToken;
    const app = await startTestAppWith(repos, {
        auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
    });
    const capture = captureConsole();
    try {
        const headers = { authorization: `Bearer ${token}` };
        await (await fetch(`${app.baseURL}/api/v1/auth/me`, { headers })).arrayBuffer();
        await (await fetch(`${app.baseURL}/api/v1/usuarios`, { headers })).arrayBuffer();
        await (await fetch(`${app.baseURL}/api/v1/nada`)).arrayBuffer();
        await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
        capture.restore();
        await app.close();
    }
    const lines = requestLines(capture.output());
    assert.deepEqual(
        lines.map((line) => [line.path, line.status, line.userId]),
        [
            ["/api/v1/auth/me", 200, user.id],
            ["/api/v1/usuarios", 403, user.id],
            ["/api/v1/nada", 401, undefined],
        ],
    );
});

class UnprocessableAccountRepository extends InMemoryAccountRepository {
    override findById(_id: string): Promise<Account | null> {
        return Promise.reject(new UnprocessableEntityError("no procesable"));
    }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));

async function observed(
    run: (app: Awaited<ReturnType<typeof startTestApp>>) => Promise<void>,
    overrides: Parameters<typeof startTestApp>[0] = {},
): Promise<Record<string, unknown>[]> {
    const app = await startTestApp(overrides);
    const capture = captureConsole();
    try {
        await run(app);
        await settle();
    } finally {
        capture.restore();
        await app.close();
    }
    return requestLines(capture.output());
}

void test("el nivel sigue al estado: info por debajo de 400, warn en 4xx y error desde 500", async () => {
    const lines = await observed(
        async (app) => {
            await (await app.api("/health")).arrayBuffer();
            await (await app.api("/nada")).arrayBuffer();
            await (await app.api("/accounts/whatever")).arrayBuffer();
        },
        { accountRepository: new ExplodingAccountRepository() },
    );
    assert.deepEqual(
        lines.map((line) => [line.status, line.level]),
        [
            [200, "info"],
            [404, "warn"],
            [500, "error"],
        ],
    );
});

void test("cada línea escribe por el método de console de su nivel", async () => {
    const methods = ["log", "info", "warn", "error"] as const;
    const original = Object.fromEntries(methods.map((method) => [method, console[method].bind(console)]));
    const used: string[] = [];
    const app = await startTestApp({ accountRepository: new ExplodingAccountRepository() });
    for (const method of methods) {
        console[method] = (line: unknown): void => {
            if (typeof line === "string" && line.includes('"http_request"')) used.push(method);
        };
    }
    try {
        await (await app.api("/health")).arrayBuffer();
        await (await app.api("/nada")).arrayBuffer();
        await (await app.api("/accounts/whatever")).arrayBuffer();
        await settle();
    } finally {
        for (const method of methods) console[method] = original[method] as typeof console.log;
        await app.close();
    }
    assert.deepEqual(used, ["info", "warn", "error"]);
});

void test("errorCode refleja el código del envelope en 400, 401, 403, 404 y 409 y route la plantilla de Express cuando hubo ruta", async () => {
    const repos = createMemoryRepositories();
    const tokenService = createJwtTokenService(testJwtConfig(), { now: fakeClock().now });
    const member = makeUser({ role: UserRole.MEMBER, email: "member@example.test" });
    await repos.userRepository.save(member);
    const token = (await tokenService.sign(member.id)).accessToken;
    const app = await startTestAppWith(repos, {
        auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
    });
    const capture = captureConsole();
    const json = { "content-type": "application/json" };
    try {
        const authed = { authorization: `Bearer ${token}` };
        await (await fetch(`${app.baseURL}/api/v1/auth/me`)).arrayBuffer();
        await (await fetch(`${app.baseURL}/api/v1/usuarios`, { headers: authed })).arrayBuffer();
        await (await fetch(`${app.baseURL}/api/v1/accounts/${randomUUID()}`, { headers: authed })).arrayBuffer();
        const body = JSON.stringify({ email: "dup@example.test", password: "Clave1234", name: "Dup" });
        await (await fetch(`${app.baseURL}/api/v1/auth/register`, { method: "POST", headers: json, body })).text();
        await (await fetch(`${app.baseURL}/api/v1/auth/register`, { method: "POST", headers: json, body })).text();
        await (await fetch(`${app.baseURL}/api/v1/accounts?desconocido=1`, { headers: authed })).arrayBuffer();
        await settle();
    } finally {
        capture.restore();
        await app.close();
    }
    const lines = requestLines(capture.output());
    assert.deepEqual(
        lines.map((line) => [line.status, line.errorCode, line.route, line.level]),
        [
            [401, "unauthorized", undefined, "warn"],
            [403, "forbidden", "/api/v1/usuarios", "warn"],
            [404, "not_found", "/api/v1/accounts/:id", "warn"],
            [201, undefined, "/api/v1/auth/register", "info"],
            [409, "conflict", "/api/v1/auth/register", "warn"],
            [400, "invalid_request", "/api/v1/accounts", "warn"],
        ],
    );
});

void test("un error de dominio 422 deja errorCode unprocessable_entity y nivel warn", async () => {
    const [entry] = await observed(
        async (app) => {
            await (await app.api("/accounts/cualquiera")).arrayBuffer();
        },
        { accountRepository: new UnprocessableAccountRepository() },
    );
    assert.equal(entry.status, 422);
    assert.equal(entry.errorCode, "unprocessable_entity");
    assert.equal(entry.level, "warn");
});

void test("una ruta inexistente no lleva route y la línea solo contiene los campos previstos", async () => {
    const [entry] = await observed(async (app) => {
        await (await fetch(`${app.baseURL}/api/v1/nada-${randomUUID()}`)).arrayBuffer();
    });
    assert.equal(entry.route, undefined);
    assert.deepEqual(Object.keys(entry).sort(), [
        "at",
        "durationMs",
        "errorCode",
        "event",
        "level",
        "method",
        "path",
        "requestId",
        "status",
    ]);
    assert.match(String(entry.requestId), /^[0-9a-f-]{36}$/);
});

void test("no registra query, cuerpo, cabeceras, cookies ni dirección IP", async () => {
    const capture = captureConsole();
    const app = await startTestApp();
    try {
        const response = await fetch(`${app.baseURL}/api/v1/auth/login?correo=query@example.test`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                authorization: "Bearer cabecera-secreta-123",
                cookie: "sid=cookie-secreta-456",
                "user-agent": "agente-unico-789",
            },
            body: JSON.stringify({ email: "cuerpo@example.test", password: "ClaveCuerpo-321" }),
        });
        await response.arrayBuffer();
        await settle();
    } finally {
        capture.restore();
        await app.close();
    }
    const output = capture.output();
    assert.ok(requestLines(output).length === 1);
    for (const sentinel of [
        "query@example.test",
        "cabecera-secreta-123",
        "cookie-secreta-456",
        "agente-unico-789",
        "cuerpo@example.test",
        "ClaveCuerpo-321",
        "127.0.0.1",
    ]) {
        assert.ok(!output.includes(sentinel), sentinel);
    }
});

void test("con requestLogging desactivado no se emite http_request pero la respuesta conserva X-Request-Id", async () => {
    const app = await startTestApp({ requestLogging: false });
    const capture = captureConsole();
    try {
        const response = await fetch(`${app.baseURL}/api/v1/health`);
        await response.arrayBuffer();
        await settle();
        assert.match(response.headers.get("x-request-id") ?? "", /^[0-9a-f-]{36}$/);
    } finally {
        capture.restore();
        await app.close();
    }
    assert.deepEqual(requestLines(capture.output()), []);
});

void test("un console que lanza no cambia la respuesta", async () => {
    const app = await startTestApp();
    const baseline = await fetch(`${app.baseURL}/api/v1/nada`);
    const expected = await baseline.text();
    const original = { log: console.log, info: console.info, warn: console.warn, error: console.error };
    const broken = (): void => {
        throw new Error("console roto");
    };
    console.log = broken;
    console.info = broken;
    console.warn = broken;
    console.error = broken;
    let status: number;
    let text: string;
    try {
        const response = await fetch(`${app.baseURL}/api/v1/nada`);
        status = response.status;
        text = await response.text();
        await settle();
    } finally {
        Object.assign(console, original);
        await app.close();
    }
    assert.equal(status, 401);
    assert.equal(text, expected);
});
