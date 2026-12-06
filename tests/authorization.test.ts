import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { UserRole } from "../src/domain/enums.js";
import { Permission } from "../src/domain/permissions.js";
import { createJwtTokenService } from "../src/infrastructure/security/jose-token-service.js";
import { isAuthorizationGuard, requirePermission, requireRole } from "../src/presentation/authorization.js";
import { errorHandler } from "../src/presentation/error-handlers.js";
import { ERROR_MESSAGES } from "../src/presentation/http.js";
import {
    StubUserRepository,
    VALID_HEADER,
    buildAuthTestApp,
    captureConsole,
    fakeClock,
    forgeToken,
    makeUser,
    rawRequest,
    serve,
    testJwtConfig,
    validClaims,
} from "./support/auth-support.js";
import type { RunningApp } from "./support/auth-support.js";

const clock = fakeClock();
const users = new StubUserRepository();
const service = createJwtTokenService(testJwtConfig(), { now: clock.now });
const admin = users.add(makeUser({ role: UserRole.HOUSEHOLD_ADMIN, email: "boss@example.test" }));
const member = users.add(makeUser({ role: UserRole.MEMBER, email: "member@example.test" }));
const reader = users.add(makeUser({ role: UserRole.READER, email: "reader@example.test" }));
const calls = { count: 0 };
let running: RunningApp;
let bare: RunningApp;

before(async () => {
    const handler = (_req: express.Request, res: express.Response): void => {
        calls.count += 1;
        res.status(200).json({ ok: true });
    };
    running = await serve(
        buildAuthTestApp({
            tokenService: service,
            userRepository: users,
            configureProtected: (router) => {
                router.get("/api/v1/test/admins", requireRole(UserRole.HOUSEHOLD_ADMIN), handler);
                router.get("/api/v1/test/writers", requireRole(UserRole.HOUSEHOLD_ADMIN, UserRole.MEMBER), handler);
                router.get("/api/v1/test/own/:id", requirePermission(Permission.RESOURCE_WRITE_OWN), handler);
                router.get("/api/v1/test/anyone", requirePermission(Permission.RESOURCE_READ), handler);
            },
        }),
    );
    const bareApp = express();
    bareApp.get("/guarded", requireRole(UserRole.HOUSEHOLD_ADMIN), handler);
    bareApp.use(errorHandler);
    bare = await serve(bareApp);
});

after(async () => {
    await running.close();
    await bare.close();
});

async function tokenOf(userId: string): Promise<string> {
    return (await service.sign(userId)).accessToken;
}

async function get(path: string, userId?: string) {
    const headers: Record<string, string> = {};
    if (userId) headers.authorization = `Bearer ${await tokenOf(userId)}`;
    return rawRequest(running.baseURL, { path, headers });
}

void test("un rol permitido por requireRole pasa al controlador con 200", async () => {
    const before = calls.count;
    assert.equal((await get("/api/v1/test/admins", admin.id)).status, 200);
    assert.equal(calls.count, before + 1);
});

void test("un rol no permitido por requireRole recibe 403 y el controlador no se ejecuta", async () => {
    const before = calls.count;
    for (const user of [member, reader]) {
        const response = await get("/api/v1/test/admins", user.id);
        assert.equal(response.status, 403);
        assert.deepEqual(JSON.parse(response.text), {
            error: { code: "forbidden", message: ERROR_MESSAGES.forbidden },
        });
    }
    assert.equal(calls.count, before);
});

void test("requireRole acepta varios roles y rechaza al resto", async () => {
    assert.equal((await get("/api/v1/test/writers", admin.id)).status, 200);
    assert.equal((await get("/api/v1/test/writers", member.id)).status, 200);
    assert.equal((await get("/api/v1/test/writers", reader.id)).status, 403);
});

void test("requirePermission resuelve la matriz a los roles que tienen el permiso", async () => {
    assert.equal((await get("/api/v1/test/own/abc", admin.id)).status, 200);
    assert.equal((await get("/api/v1/test/own/abc", member.id)).status, 200);
    assert.equal((await get("/api/v1/test/own/abc", reader.id)).status, 403);
    for (const user of [admin, member, reader]) {
        assert.equal((await get("/api/v1/test/anyone", user.id)).status, 200);
    }
});

void test("sin token la autenticación corre antes y responde 401 con WWW-Authenticate sin tocar el controlador", async () => {
    const before = calls.count;
    const response = await get("/api/v1/test/admins");
    assert.equal(response.status, 401);
    assert.equal(response.headers["www-authenticate"], "Bearer");
    assert.equal(calls.count, before);
});

void test("una guardia montada sin authenticate falla cerrada con 401 y no ejecuta el controlador", async () => {
    const before = calls.count;
    const response = await rawRequest(bare.baseURL, { path: "/guarded" });
    assert.equal(response.status, 401);
    assert.equal(calls.count, before);
});

void test("el rol efectivo sale de la base aunque el token lleve un claim role forjado", async () => {
    const forged = forgeToken(VALID_HEADER, validClaims(clock, { sub: reader.id, role: "HOUSEHOLD_ADMIN" }));
    const response = await rawRequest(running.baseURL, {
        path: "/api/v1/test/admins",
        headers: { authorization: `Bearer ${forged}` },
    });
    assert.equal(response.status, 403);
});

void test("toda denegación 403 tiene el mismo tipo de contenido y el mismo cuerpo textual y ninguna cabecera WWW-Authenticate", async () => {
    const responses = [
        await get("/api/v1/test/admins", member.id),
        await get("/api/v1/test/admins", reader.id),
        await get("/api/v1/test/own/abc", reader.id),
        await get("/api/v1/test/writers", reader.id),
    ];
    for (const response of responses) {
        assert.equal(response.status, 403);
        assert.equal(response.text, responses[0].text);
        assert.equal(response.headers["content-type"], responses[0].headers["content-type"]);
        assert.equal(response.headers["www-authenticate"], undefined);
    }
});

void test("requireRole sin argumentos o con un valor que no es un UserRole lanza al construirse", () => {
    assert.throws(() => requireRole(), /authorization guard/);
    assert.throws(() => requireRole(...(["ADMIN"] as unknown as UserRole[])), /authorization guard/);
    assert.throws(() => requireRole(...([UserRole.MEMBER, ""] as unknown as UserRole[])), /authorization guard/);
});

void test("isAuthorizationGuard es verdadero solo para las guardias construidas por el módulo", () => {
    assert.equal(isAuthorizationGuard(requireRole(UserRole.READER)), true);
    assert.equal(isAuthorizationGuard(requirePermission(Permission.PROFILE_READ)), true);
    assert.equal(
        isAuthorizationGuard((_req: unknown, _res: unknown, next: () => void) => {
            next();
        }),
        false,
    );
    assert.equal(isAuthorizationGuard(undefined), false);
    assert.equal(isAuthorizationGuard("requireRole"), false);
});

void test("un 403 escribe una línea access_denied con la plantilla de la ruta y sin datos sensibles", async () => {
    const capture = captureConsole();
    let output: string;
    try {
        const token = await tokenOf(reader.id);
        await rawRequest(running.baseURL, {
            path: "/api/v1/test/own/secret-id-123",
            headers: { authorization: `Bearer ${token}` },
        });
        output = capture.output();
    } finally {
        capture.restore();
    }
    const lines = output.split("\n").filter((line) => line.includes("access_denied"));
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]) as Record<string, unknown>;
    assert.deepEqual(Object.keys(entry).sort(), ["at", "event", "level", "method", "role", "route", "userId"]);
    assert.equal(entry.event, "access_denied");
    assert.equal(entry.userId, reader.id);
    assert.equal(entry.role, UserRole.READER);
    assert.equal(entry.method, "GET");
    assert.equal(entry.route, "/api/v1/test/own/:id");
    for (const secret of [await tokenOf(reader.id), "Bearer", "reader@example.test", "secret-id-123"]) {
        assert.ok(!output.includes(secret), secret);
    }
});

void test("un 401 no escribe líneas access_denied", async () => {
    const capture = captureConsole();
    try {
        await get("/api/v1/test/admins");
        assert.ok(!capture.output().includes("access_denied"));
    } finally {
        capture.restore();
    }
});
