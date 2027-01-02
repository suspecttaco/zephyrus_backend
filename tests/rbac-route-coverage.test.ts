import { randomUUID } from "node:crypto";
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { UserRole } from "../src/domain/enums.js";
import { Permission } from "../src/domain/permissions.js";
import { rolesWith } from "../src/domain/permissions.js";
import { createJwtTokenService } from "../src/infrastructure/security/jose-token-service.js";
import { BestEffortSecurityAuditRecorder } from "../src/application/security-audit-recorder.js";
import { DEFAULT_SECURITY_AUDIT_LIMITS, SecurityAuditLimiter } from "../src/application/security-audit-limiter.js";
import { SubjectFingerprint } from "../src/application/security-subject-fingerprint.js";
import { guardRoles, isAuthorizationGuard, requirePermission, requireRole } from "../src/presentation/authorization.js";
import {
    StubUserRepository,
    buildAuthTestApp,
    fakeClock,
    makeUser,
    serve,
    testJwtConfig,
} from "./support/auth-support.js";
import { collectRoutes, findPolicyViolations, PUBLIC_V1_PATHS, startRbacApp } from "./support/rbac-support.js";
import type { RbacApp } from "./support/rbac-support.js";
import { fastPasswordHasher } from "./support/hasher-support.js";
import { createMemoryRepositories, startTestAppWith } from "./helpers.js";
import { allSecurity } from "./support/security-audit.js";

let app: RbacApp;

before(async () => {
    app = await startRbacApp();
});

after(async () => {
    await app.close();
});

const noop = (_req: express.Request, res: express.Response): void => {
    res.end();
};

void test("la app real declara una guardia como primer manejador de cada método de toda ruta /api/v1 no pública", () => {
    const routes = collectRoutes(app.app);
    assert.ok(routes.filter((route) => route.path.startsWith("/api/v1")).length >= 7);
    assert.deepEqual(findPolicyViolations(routes, PUBLIC_V1_PATHS), []);
});

void test("las rutas /api/v1 de la app real son exactamente las públicas más las protegidas conocidas", () => {
    const paths = collectRoutes(app.app)
        .map((route) => route.path)
        .filter((path) => path.startsWith("/api/v1"))
        .sort();
    assert.deepEqual(paths, [
        "/api/v1/auth/account-deletion",
        "/api/v1/auth/change-code",
        "/api/v1/auth/email-change",
        "/api/v1/auth/email-change/cancel",
        "/api/v1/auth/email-change/confirm",
        "/api/v1/auth/email-verification",
        "/api/v1/auth/email-verification/confirm",
        "/api/v1/auth/google/callback",
        "/api/v1/auth/google/link",
        "/api/v1/auth/google/start",
        "/api/v1/auth/google/unlink",
        "/api/v1/auth/login",
        "/api/v1/auth/logout",
        "/api/v1/auth/me",
        "/api/v1/auth/methods",
        "/api/v1/auth/password",
        "/api/v1/auth/password-recovery",
        "/api/v1/auth/password-recovery/confirm",
        "/api/v1/auth/providers",
        "/api/v1/auth/refresh-token",
        "/api/v1/auth/refresh-token/revoke",
        "/api/v1/auth/register",
        "/api/v1/bitacora",
        "/api/v1/categoriagastos",
        "/api/v1/categoriagastos/:id",
        "/api/v1/categorias",
        "/api/v1/categorias/:categoryId",
        "/api/v1/categorias/:categoryId/restaurar",
        "/api/v1/comentarios",
        "/api/v1/comentarios/:id",
        "/api/v1/compras-plazos",
        "/api/v1/compras-plazos/:id",
        "/api/v1/compras-plazos/:id/adelantar",
        "/api/v1/compras-plazos/:id/cancelar",
        "/api/v1/compras-plazos/:id/fecha-asiento",
        "/api/v1/compras-plazos/:id/fecha-asiento/simular",
        "/api/v1/compras-plazos/:id/simular",
        "/api/v1/compras-plazos/resumen",
        "/api/v1/compras-plazos/simular",
        "/api/v1/contactos",
        "/api/v1/contactos/:id",
        "/api/v1/contactos/:id/archivar",
        "/api/v1/contactos/:id/cobros",
        "/api/v1/contactos/:id/por-cobrar",
        "/api/v1/contactos/:id/restaurar",
        "/api/v1/cuentas",
        "/api/v1/cuentas/:accountId/movimientos",
        "/api/v1/cuentas/:accountId/movimientos/:movementId",
        "/api/v1/cuentas/:id",
        "/api/v1/cuentas/:id/ciclos",
        "/api/v1/cuentas/:id/pagos",
        "/api/v1/cuentas/:id/resumen",
        "/api/v1/cuentas/cortes",
        "/api/v1/deudas-hogar",
        "/api/v1/deudas-hogar/:id",
        "/api/v1/deudas-hogar/:id/anular",
        "/api/v1/deudas-hogar/:id/cobros",
        "/api/v1/deudas-hogar/:id/disputar",
        "/api/v1/deudas-hogar/:id/resolver-disputa",
        "/api/v1/deudas-hogar/:id/retirar-disputa",
        "/api/v1/deudas-hogar/:id/vencimiento",
        "/api/v1/deudas-hogar/resumen",
        "/api/v1/deudas-personales",
        "/api/v1/deudas-personales/:id",
        "/api/v1/deudas-personales/:id/anular",
        "/api/v1/deudas-personales/:id/cobros",
        "/api/v1/deudas-personales/:id/vencimiento",
        "/api/v1/deudas-personales/resumen",
        "/api/v1/eventos",
        "/api/v1/gastos",
        "/api/v1/gastos/:id",
        "/api/v1/gastos/repartir",
        "/api/v1/grupohogares",
        "/api/v1/grupohogares/:id",
        "/api/v1/grupohogares/:id/invitaciones",
        "/api/v1/grupohogares/:id/invitaciones/:invitationId",
        "/api/v1/grupohogares/:id/miembros",
        "/api/v1/grupohogares/:id/miembros/:usuarioId",
        "/api/v1/grupos/:id/balance",
        "/api/v1/grupos/:id/balances",
        "/api/v1/grupos/:id/categorias",
        "/api/v1/grupos/:id/categorias/:categoryId",
        "/api/v1/grupos/:id/categorias/:categoryId/restaurar",
        "/api/v1/grupos/:id/deudas",
        "/api/v1/grupos/:id/libreta",
        "/api/v1/grupos/:id/limites",
        "/api/v1/grupos/:id/mi-parte",
        "/api/v1/grupos/:id/mi-parte/detalle",
        "/api/v1/grupos/:id/resumen",
        "/api/v1/health",
        "/api/v1/inversiones",
        "/api/v1/inversiones/:id",
        "/api/v1/inversiones/:id/aportes",
        "/api/v1/inversiones/:id/rendimientos",
        "/api/v1/invitaciones/aceptar",
        "/api/v1/invitaciones/consultar",
        "/api/v1/items",
        "/api/v1/limites",
        "/api/v1/liquidaciones",
        "/api/v1/liquidaciones/:id",
        "/api/v1/liquidaciones/:id/anulada",
        "/api/v1/liquidaciones/:id/calculada_pendiente",
        "/api/v1/liquidaciones/:id/estado",
        "/api/v1/liquidaciones/:id/historial",
        "/api/v1/liquidaciones/:id/notificada",
        "/api/v1/liquidaciones/:id/pagada_en_revision",
        "/api/v1/liquidaciones/:id/verificada_liquidada",
        "/api/v1/liquidaciones/saldar",
        "/api/v1/listas-compras",
        "/api/v1/listas-compras/:id",
        "/api/v1/listas-compras/:id/items",
        "/api/v1/listas-compras/:id/items/:itemId/comprar",
        "/api/v1/locales",
        "/api/v1/monedas",
        "/api/v1/movimientos",
        "/api/v1/notificaciones",
        "/api/v1/notificaciones/:id",
        "/api/v1/notificaciones/:id/leida",
        "/api/v1/notificaciones/leidas",
        "/api/v1/notificaciones/no-leidas",
        "/api/v1/novedades",
        "/api/v1/novedades/gestion",
        "/api/v1/novedades/gestion/:id",
        "/api/v1/novedades/pendientes",
        "/api/v1/novedades/vista",
        "/api/v1/pagos-recurrentes",
        "/api/v1/pagos-recurrentes/:id",
        "/api/v1/pagos-recurrentes/:id/confirmaciones",
        "/api/v1/pagos-recurrentes/ocurrencias",
        "/api/v1/participaciongastos",
        "/api/v1/participaciongastos/:id",
        "/api/v1/prestamos",
        "/api/v1/prestamos/:id",
        "/api/v1/prestamos/:id/abonos",
        "/api/v1/prestamos/:id/liquidar",
        "/api/v1/presupuestos",
        "/api/v1/reportes/analitica",
        "/api/v1/reportes/balance",
        "/api/v1/reportes/distribucion-gastos",
        "/api/v1/reportes/exportar/csv",
        "/api/v1/reportes/exportar/excel",
        "/api/v1/reportes/exportar/pdf",
        "/api/v1/reportes/gasto-vs-presupuesto",
        "/api/v1/reportes/mensual",
        "/api/v1/reportes/personal/balance",
        "/api/v1/reportes/personal/distribucion-gastos",
        "/api/v1/soporte/solicitudes",
        "/api/v1/soporte/solicitudes/:id",
        "/api/v1/soporte/usuarios/:id",
        "/api/v1/soporte/usuarios/:id/cambio-correo",
        "/api/v1/soporte/usuarios/:id/enlace-contrasena",
        "/api/v1/tablero",
        "/api/v1/usuarios",
        "/api/v1/usuarios/:id",
        "/api/v1/usuarios/:id/preferencias",
        "/api/v1/usuarios/:id/rol",
        "/api/v1/zonas-horarias",
    ]);
});

void test("una ruta protegida sin guardia hace que la comprobación falle", () => {
    const probe = express();
    probe.get("/api/v1/sin-politica", noop);
    probe.route("/api/v1/mixta").get(requireRole(UserRole.READER), noop).post(noop);
    const violations = findPolicyViolations(collectRoutes(probe), []);
    assert.deepEqual(violations, [
        "GET /api/v1/sin-politica: sin guardia como primer manejador",
        "POST /api/v1/mixta: sin guardia como primer manejador",
    ]);
});

void test("una guardia que no es el primer manejador no cuenta como política", () => {
    const probe = express();
    probe.get(
        "/api/v1/tarde",
        (_req, _res, next) => {
            next();
        },
        requireRole(UserRole.READER),
        noop,
    );
    assert.equal(findPolicyViolations(collectRoutes(probe), []).length, 1);
});

void test("una ruta protegida con guardia en todos sus métodos no produce violaciones", () => {
    const probe = express();
    probe
        .route("/api/v1/con-politica")
        .get(requirePermission(Permission.RESOURCE_READ), noop)
        .all(requirePermission(Permission.RESOURCE_MANAGE), noop);
    assert.deepEqual(findPolicyViolations(collectRoutes(probe), []), []);
});

void test("una ruta pública fuera de la lista permitida se detecta, y una pública con guardia o ausente también", () => {
    const probe = express();
    probe.get("/api/v1/nueva-publica", noop);
    probe.get("/api/v1/publica-con-guardia", requireRole(UserRole.READER), noop);
    const violations = findPolicyViolations(collectRoutes(probe), ["/api/v1/publica-con-guardia", "/api/v1/fantasma"]);
    assert.equal(violations.length, 3);
    assert.ok(violations.some((message) => message.startsWith("GET /api/v1/nueva-publica")));
    assert.ok(violations.some((message) => message.startsWith("/api/v1/publica-con-guardia")));
    assert.ok(violations.some((message) => message.startsWith("/api/v1/fantasma")));
});

void test("las rutas públicas permitidas son exactamente health, items, register, login, las dos rutas de renovación las tres de la cuenta por token y las tres de Google", () => {
    assert.deepEqual([...PUBLIC_V1_PATHS].sort(), [
        "/api/v1/auth/email-change/cancel",
        "/api/v1/auth/email-change/confirm",
        "/api/v1/auth/email-verification/confirm",
        "/api/v1/auth/google/callback",
        "/api/v1/auth/google/start",
        "/api/v1/auth/login",
        "/api/v1/auth/password-recovery",
        "/api/v1/auth/password-recovery/confirm",
        "/api/v1/auth/providers",
        "/api/v1/auth/refresh-token",
        "/api/v1/auth/refresh-token/revoke",
        "/api/v1/auth/register",
        "/api/v1/health",
        "/api/v1/items",
    ]);
});

void test("R21: /api/v1/eventos lleva la guardia de RESOURCE_READ como primer manejador de GET y del resto de métodos", () => {
    const route = collectRoutes(app.app).find((candidate) => candidate.path === "/api/v1/eventos");
    assert.ok(route);
    const firstOf = (method: string) =>
        route.handlers.find((entry) => entry.method === undefined || entry.method === method)?.handler;
    for (const method of ["get", "post", "put", "patch", "delete"]) {
        assert.equal(isAuthorizationGuard(firstOf(method)), true, method);
    }
    assert.deepEqual(rolesWith(Permission.RESOURCE_READ), Object.values(UserRole));
});

void test("R13: /api/v1/bitacora lleva la guardia de AUDIT_READ como primer manejador de GET y del resto de métodos", () => {
    const route = collectRoutes(app.app).find((candidate) => candidate.path === "/api/v1/bitacora");
    assert.ok(route);
    const firstOf = (method: string) =>
        route.handlers.find((entry) => entry.method === undefined || entry.method === method)?.handler;
    for (const method of ["get", "post", "put", "patch", "delete"]) {
        assert.equal(isAuthorizationGuard(firstOf(method)), true, method);
    }
    assert.deepEqual(rolesWith(Permission.AUDIT_READ), [UserRole.SYSTEM_ADMIN]);
});

void test("R13: /api/v1/bitacora da 401 sin token y 403 con el rol real de un miembro o lector", async () => {
    assert.equal((await app.send("GET", "/api/v1/bitacora")).status, 401);
    assert.equal((await app.send("GET", "/api/v1/bitacora", { token: "a.b.c" })).status, 401);
    for (const role of [UserRole.MEMBER, UserRole.READER]) {
        const user = await app.addUser(role, `${role.toLowerCase()}-audit@example.test`);
        const reply = await app.send("GET", "/api/v1/bitacora", { token: await app.tokenOf(user) });
        assert.equal(reply.status, 403, role);
    }
    const admin = await app.addUser(UserRole.SYSTEM_ADMIN, "admin-audit@example.test");
    assert.equal((await app.send("GET", "/api/v1/bitacora", { token: await app.tokenOf(admin) })).status, 200);
});

void test("R12: /api/v1/grupos/:id/resumen lleva la guardia de RESOURCE_READ como primer manejador de GET y del resto de métodos", () => {
    const route = collectRoutes(app.app).find((candidate) => candidate.path === "/api/v1/grupos/:id/resumen");
    assert.ok(route);
    const firstOf = (method: string) =>
        route.handlers.find((entry) => entry.method === undefined || entry.method === method)?.handler;
    for (const method of ["get", "post", "put", "patch", "delete"]) {
        assert.equal(isAuthorizationGuard(firstOf(method)), true, method);
    }
    assert.deepEqual(rolesWith(Permission.RESOURCE_READ), Object.values(UserRole));
});

void test("R12: /api/v1/grupos/:id/resumen da 401 sin token o con token invalido y 403 a quien no pertenece al hogar", async () => {
    const group = "/api/v1/grupos/" + randomUUID() + "/resumen";
    assert.equal((await app.send("GET", group)).status, 401);
    assert.equal((await app.send("GET", group, { token: "a.b.c" })).status, 401);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        assert.equal((await app.send(method, group)).status, 401, method);
    }
    for (const role of [UserRole.MEMBER, UserRole.READER]) {
        const user = await app.addUser(role, `${role.toLowerCase()}-resumen@example.test`);
        const reply = await app.send("GET", group, { token: await app.tokenOf(user) });
        assert.equal(reply.status, 403, role);
    }
});

void test("R21: sin token /api/v1/eventos da 401 y una guardia aislada de rol niega el rol ajeno con 403", async () => {
    assert.equal((await app.send("GET", "/api/v1/eventos")).status, 401);
    assert.equal((await app.send("GET", "/api/v1/eventos", { token: "a.b.c" })).status, 401);

    const users = new StubUserRepository();
    const clock = fakeClock();
    const tokenService = createJwtTokenService(testJwtConfig(), { now: clock.now });
    const isolated = await serve(
        buildAuthTestApp({
            tokenService,
            userRepository: users,
            configureProtected: (router) => {
                router.route("/api/v1/test/solo-admin").get(requireRole(UserRole.SYSTEM_ADMIN), noop);
            },
        }),
    );
    try {
        const member = users.add(makeUser({ role: UserRole.MEMBER }));
        const admin = users.add(makeUser({ role: UserRole.SYSTEM_ADMIN }));
        const call = async (who: { id: string }) =>
            fetch(`${isolated.baseURL}/api/v1/test/solo-admin`, {
                headers: { authorization: `Bearer ${(await tokenService.sign(who.id)).accessToken}` },
            });
        assert.equal((await call(member)).status, 403);
        assert.equal((await call(admin)).status, 200);
    } finally {
        await isolated.close();
    }
});

const METHODS_UNDER_TEST = ["get", "post", "put", "patch", "delete"] as const;
const UUID_PARAM = /:[A-Za-z]+/g;

void test("R21: en cada ruta protegida un 403 real por rol deja exactamente una fila access.denied/insufficient_role", async () => {
    const repos = createMemoryRepositories();
    const clock = fakeClock();
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: clock.now });
    const wide = { ...DEFAULT_SECURITY_AUDIT_LIMITS, perKey: 1000, perIp: 100_000, global: 100_000, maxKeys: 100_000 };
    const covered = await startTestAppWith(repos, {
        requestLogging: false,
        auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
        securityAuditRecorder: new BestEffortSecurityAuditRecorder({
            repository: repos.securityAuditRepository,
            fingerprint: SubjectFingerprint.derive({}),
            limiter: new SecurityAuditLimiter(wide),
        }),
    });
    try {
        const tokens = new Map<UserRole, { token: string; id: string }>();
        for (const role of Object.values(UserRole)) {
            const user = makeUser({ role, email: `${role.toLowerCase()}-cobertura@example.test` });
            await repos.userRepository.save(user);
            tokens.set(role, { token: (await tokenService.sign(user.id)).accessToken, id: user.id });
        }
        const protectedRoutes = collectRoutes(covered.app).filter(
            (route) => route.path.startsWith("/api/v1") && !PUBLIC_V1_PATHS.some((path) => path === route.path),
        );
        let exercised = 0;
        for (const route of protectedRoutes) {
            for (const method of METHODS_UNDER_TEST) {
                const first = route.handlers.find((entry) => entry.method === undefined || entry.method === method);
                const allowed = guardRoles(first?.handler);
                if (!first || !allowed) continue;
                const denied = Object.values(UserRole).find((role) => !allowed.includes(role));
                if (denied === undefined) continue;
                const id = randomUUID();
                const path = route.path.replace(UUID_PARAM, id);
                const before = (await allSecurity(repos.auditLogRepository)).length;
                const actor = tokens.get(denied);
                assert.ok(actor);
                const response = await fetch(`${covered.baseURL}${path}`, {
                    method: method.toUpperCase(),
                    headers: { authorization: `Bearer ${actor.token}`, "content-type": "application/json" },
                    body: method === "get" ? undefined : "{}",
                });
                const label = `${method.toUpperCase()} ${route.path} como ${denied}`;
                assert.equal(response.status, 403, label);
                const rows = await allSecurity(repos.auditLogRepository);
                assert.equal(rows.length, before + 1, label);
                const { entry } = rows[rows.length - 1];
                assert.deepEqual(
                    [entry.action, entry.reason, entry.actorId, entry.resource],
                    ["access.denied", "insufficient_role", actor.id, `${method.toUpperCase()} ${route.path}`],
                    label,
                );
                assert.equal(entry.entityId, route.path.includes(":") ? id : null, label);
                exercised += 1;
            }
        }
        assert.ok(exercised >= 40, `solo ${String(exercised)} combinaciones ejercitadas`);
    } finally {
        await covered.close();
    }
});

void test("R21: las rutas con propiedad dejan not_owner_or_member ante un recurso u hogar ajeno", async () => {
    const owned = [
        "/api/v1/gastos/:id",
        "/api/v1/liquidaciones/:id",
        "/api/v1/participaciongastos/:id",
        "/api/v1/grupohogares/:id",
        "/api/v1/grupos/:id/resumen",
    ];
    const rbac = await startRbacApp();
    try {
        const member = await rbac.addUser(UserRole.MEMBER, "propiedad@example.test");
        const token = await rbac.tokenOf(member);
        for (const template of owned) {
            const id = randomUUID();
            const before = (await allSecurity(rbac.repos.auditLogRepository)).length;
            const reply = await rbac.send("GET", template.replace(":id", id), { token });
            assert.equal(reply.status, 403, template);
            const rows = await allSecurity(rbac.repos.auditLogRepository);
            assert.equal(rows.length, before + 1, template);
            const { entry } = rows[rows.length - 1];
            assert.deepEqual(
                [entry.reason, entry.resource, entry.entityId],
                ["not_owner_or_member", `GET ${template}`, id],
                template,
            );
        }
    } finally {
        await rbac.close();
    }
});

void test("R21: /bitacora sigue con AUDIT_READ como primer manejador y solo el administrador lo pasa", () => {
    const route = collectRoutes(app.app).find((candidate) => candidate.path === "/api/v1/bitacora");
    assert.ok(route);
    for (const method of METHODS_UNDER_TEST) {
        const handler: unknown = route.handlers.find(
            (entry) => entry.method === undefined || entry.method === method,
        )?.handler;
        assert.deepEqual(guardRoles(handler), [UserRole.SYSTEM_ADMIN], method);
    }
});
