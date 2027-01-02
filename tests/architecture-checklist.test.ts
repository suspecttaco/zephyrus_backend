import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { startTestApp } from "./helpers.js";

const ROOT = new URL("..", import.meta.url).pathname;

function sourceFiles(dir: string): string[] {
    return readdirSync(join(ROOT, dir)).map((name) => join(dir, name));
}

void test("controladores y rutas no importan de infrastructure, jose ni argon2", () => {
    const files = [...sourceFiles("src/presentation/controllers"), ...sourceFiles("src/presentation/routes")];
    assert.ok(files.length >= 6);
    for (const file of files) {
        const text = readFileSync(join(ROOT, file), "utf8");
        assert.doesNotMatch(text, /from\s+"[^"]*infrastructure\//, file);
        assert.doesNotMatch(text, /from\s+"(jose|argon2|bcrypt)"/, file);
    }
});

const envExample = readFileSync(join(ROOT, ".env.example"), "utf8");

void test("existe la estructura modular", () => {
    for (const dir of [
        "src/presentation/controllers",
        "src/presentation/routes",
        "src/application/use-cases",
        "src/domain/entities",
        "src/infrastructure/postgres/schemas",
        "src/infrastructure/postgres/migrations",
    ]) {
        assert.ok(existsSync(join(ROOT, dir)), dir);
    }
    for (const file of [
        "src/presentation/authenticate.ts",
        "src/presentation/route-access.ts",
        "src/presentation/error-handlers.ts",
        "src/presentation/request-validation.ts",
        "src/presentation/method-not-allowed.ts",
        "src/presentation/request-logging.ts",
    ]) {
        assert.ok(existsSync(join(ROOT, file)), file);
    }
});

void test("las migraciones de usuarios y de rol están registradas", () => {
    const registry = readFileSync(join(ROOT, "src/infrastructure/postgres/migrations/index.ts"), "utf8");
    assert.match(registry, /create-users/);
    assert.match(registry, /add-user-role/);
});

void test(".env.example declara PORT, DATABASE_URL, JWT_SECRET y PASSWORD_HASH_COST", () => {
    assert.match(envExample, /^PORT=3000$/m);
    assert.match(envExample, /^DATABASE_URL=/m);
    assert.match(envExample, /^JWT_SECRET=/m);
    assert.match(envExample, /^# PASSWORD_HASH_COST=12$/m);
    assert.match(envExample, /^REDIS_URL=redis:\/\/localhost:6379$/m);
    assert.doesNotMatch(envExample, /PASSWORD_HASH_(MEMORY_KIB|TIME_COST|PARALLELISM)/);
});

const COMPOSE = join(ROOT, "docker-compose.yml");

void test(
    "el compose declara los servicios postgres y redis",
    { skip: existsSync(COMPOSE) ? false : "no existe docker-compose.yml" },
    () => {
        const compose = readFileSync(COMPOSE, "utf8");
        assert.match(compose, /^ {2}postgres:/m);
        assert.match(compose, /^ {2}redis:/m);
    },
);

void test("todas las rutas de autenticación y de usuarios viven bajo /api/v1", async () => {
    const app = await startTestApp();
    try {
        const routers = (app.app as unknown as { router: { stack: { name: string; handle: unknown }[] } }).router.stack
            .filter((layer) => layer.name === "router")
            .map((layer) => layer.handle as { stack: { route?: { path: string } }[] });
        const paths = routers.flatMap((router) =>
            router.stack.flatMap((layer) => (layer.route ? [layer.route.path] : [])),
        );
        const v1 = paths.filter((route) => route.startsWith("/api/v1"));
        assert.deepEqual(v1.sort(), [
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
        const others = paths.filter((route) => !route.startsWith("/api/v1"));
        for (const route of others) {
            assert.match(route, /^\/api\/docs/, route);
        }
    } finally {
        await app.close();
    }
});

void test("src y scripts no contienen handlers/users ni /api/users y package.json tampoco", () => {
    const files = [...walk(join(ROOT, "src")), ...walk(join(ROOT, "scripts")), join(ROOT, "package.json")];
    for (const file of files) {
        const text = readFileSync(file, "utf8");
        assert.ok(!text.includes("handlers/users") && !text.includes("/api/users"), file);
    }
    assert.ok(!existsSync(join(ROOT, "src/handlers")));
});

function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
    );
}
