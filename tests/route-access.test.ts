import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Router } from "express";
import { createJwtTokenService } from "../src/infrastructure/security/jose-token-service.js";
import { API_V1_PREFIX } from "../src/presentation/route-access.js";
import { startTestApp } from "./helpers.js";
import {
    StubUserRepository,
    buildAuthTestApp,
    fakeClock,
    makeUser,
    rawRequest,
    serve,
    testJwtConfig,
} from "./support/auth-support.js";
import type { RunningApp } from "./support/auth-support.js";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const;
const root = join(import.meta.dirname, "..");

interface RouteLayer {
    route?: { path: string };
}

const clock = fakeClock();
const users = new StubUserRepository();
const service = createJwtTokenService(testJwtConfig(), { now: clock.now });
let running: RunningApp;
let protectedRouter: Router;

before(async () => {
    running = await serve(
        buildAuthTestApp({
            tokenService: service,
            userRepository: users,
            configureProtected: (router) => {
                protectedRouter = router;
                router.get("/api/v1/test/added-later/:id", (_req, res) => {
                    res.status(200).json({ ok: true });
                });
            },
        }),
    );
});

after(async () => {
    await running.close();
});

function concretePath(path: string): string {
    return path.replace(/:\w+/g, () => randomUUID());
}

void test("cada ruta del router protegido responde 401 sin token con todos los métodos y no-401 con token válido", async () => {
    const user = users.add(makeUser());
    const { accessToken } = await service.sign(user.id);
    const paths = (protectedRouter.stack as RouteLayer[]).flatMap((layer) =>
        layer.route ? [concretePath(layer.route.path)] : [],
    );
    assert.ok(paths.length >= 3, String(paths.length));
    assert.ok(paths.some((path) => path.startsWith("/api/v1/test/added-later/")));

    for (const path of paths) {
        for (const method of METHODS) {
            const anonymous = await rawRequest(running.baseURL, { method, path });
            assert.equal(anonymous.status, 401, `${method} ${path}`);
            assert.equal(anonymous.headers["www-authenticate"], "Bearer");
            const authorized = await rawRequest(running.baseURL, {
                method,
                path,
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            assert.notEqual(authorized.status, 401, `${method} ${path} con token`);
        }
    }
});

void test("la ruta pública responde sin token y también con una cabecera Authorization inválida", async () => {
    const anonymous = await rawRequest(running.baseURL, { path: "/api/v1/test/public" });
    assert.equal(anonymous.status, 200);
    const garbage = await rawRequest(running.baseURL, {
        path: "/api/v1/test/public",
        headers: { Authorization: "Bearer basura" },
    });
    assert.equal(garbage.status, 200);
    assert.equal(garbage.text, anonymous.text);
});

void test("denegación por defecto, rutas inexistentes y métodos no permitidos dan 401 anónimos y 404/405 con token", async () => {
    const user = users.add(makeUser());
    const { accessToken } = await service.sign(user.id);
    const headers = { Authorization: `Bearer ${accessToken}` };

    const missing = "/api/v1/test/inexistente";
    assert.equal((await rawRequest(running.baseURL, { path: missing })).status, 401);
    assert.equal((await rawRequest(running.baseURL, { path: "/api/v1/otra/cosa/mas" })).status, 401);
    const missingAuthorized = await rawRequest(running.baseURL, { path: missing, headers });
    assert.equal(missingAuthorized.status, 404);
    assert.equal(missingAuthorized.headers["www-authenticate"], undefined);

    const notAllowedAnonymous = await rawRequest(running.baseURL, { method: "POST", path: "/api/v1/test/me" });
    assert.equal(notAllowedAnonymous.status, 401);
    const notAllowed = await rawRequest(running.baseURL, { method: "POST", path: "/api/v1/test/me", headers });
    assert.equal(notAllowed.status, 405);
    assert.equal(notAllowed.headers.allow, "GET");
});

void test("fuera de /api/v1 nada pasa por authenticate", async () => {
    const outside = await rawRequest(running.baseURL, { path: "/api/test/unprotected-context" });
    assert.equal(outside.status, 401);
    const unknown = await rawRequest(running.baseURL, { path: "/api/inexistente" });
    assert.equal(unknown.status, 404);
    assert.equal(API_V1_PREFIX, "/api/v1");
});

void test("ningún archivo de presentation crea un Router de express fuera de la lista permitida", () => {
    const allowed = new Set(["legacy-routes.ts", "route-access.ts"]);
    const files = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
            entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
        );
    const offenders = files(join(root, "src/presentation")).filter(
        (file) =>
            file.endsWith(".ts") &&
            !allowed.has(file.split("/").pop() ?? "") &&
            /\bRouter\(|express\.Router/.test(readFileSync(file, "utf8")),
    );
    assert.deepEqual(offenders, []);
});

void test("las rutas heredadas siguen respondiendo igual sin cabecera Authorization", async () => {
    const app = await startTestApp();
    try {
        for (const path of ["/api/health", "/api/movements/export"]) {
            const response = await rawRequest(app.baseURL, { path });
            assert.equal(response.status, 200, path);
            assert.equal(response.headers["www-authenticate"], undefined);
        }
        const unknown = await rawRequest(app.baseURL, { path: "/api/v1/inexistente" });
        assert.equal(unknown.status, 401);
        assert.equal(unknown.headers["www-authenticate"], "Bearer");
    } finally {
        await app.close();
    }
});
