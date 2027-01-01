import { test } from "node:test";
import assert from "node:assert/strict";
import type { LoginAttemptStore } from "../src/application/login-attempt-store.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { WriteQuota } from "../src/application/write-quota.js";
import { consumesWriteQuota } from "../src/presentation/route-access.js";
import { startTestApp } from "./helpers.js";
import type { TestApp } from "./helpers.js";
import { cashAccount, created, send } from "./support/limits-world.js";
import { collectRoutes } from "./support/rbac-support.js";

const DAY_MS = 86_400_000;

async function withQuota(store: LoginAttemptStore, limit: number, run: (app: TestApp) => Promise<void>): Promise<void> {
    const app = await startTestApp({ writeQuota: new WriteQuota(store, limit) });
    try {
        await run(app);
    } finally {
        await app.close();
    }
}

function clockedStore() {
    let now = Date.UTC(2026, 11, 28, 12, 0, 0);
    return {
        store: new MemoryLoginAttemptStore(() => now),
        advance: (ms: number) => {
            now += ms;
        },
    };
}

void test("N99 R6: al agotar el cupo responde 429 con Retry-After sin ejecutar y se libera a las 24 horas", async () => {
    const { store, advance } = clockedStore();
    await withQuota(store, 2, async (app) => {
        await created(app, "/cuentas", cashAccount("Una"));
        advance(3_600_000);
        await created(app, "/cuentas", cashAccount("Dos"));
        const over = await send(app, "POST", "/cuentas", cashAccount("Tres"));
        assert.equal(over.status, 429);
        assert.equal(over.headers.get("retry-after"), String((DAY_MS - 3_600_000) / 1000));
        const error = over.body.error as { code: string; details: { limit: number }[] };
        assert.equal(error.code, "write_quota_exceeded");
        assert.equal(error.details[0].limit, 2);
        const listed = await send(app, "GET", "/cuentas");
        assert.equal(listed.status, 200);
        assert.equal((listed.body as unknown as unknown[]).length, 2);
        advance(DAY_MS);
        await created(app, "/cuentas", cashAccount("Tres"));
    });
});

void test("N99 R7: con el cupo agotado siguen las rutas exentas", async () => {
    await withQuota(new MemoryLoginAttemptStore(), 1, async (app) => {
        await created(app, "/cuentas", cashAccount());
        const exempt = [
            ["POST", "/compras-plazos/simular"],
            ["PATCH", "/notificaciones/leidas"],
            ["POST", "/auth/change-code"],
        ] as const;
        for (const [method, path] of exempt) {
            assert.notEqual((await send(app, method, path, {})).status, 429, path);
        }
        assert.equal((await send(app, "POST", "/cuentas", cashAccount())).status, 429);
    });
});

void test("N99 R7: el borrado de un usuario y la variante con mayusculas o barra final se clasifican igual", () => {
    assert.equal(consumesWriteQuota("DELETE", "/api/v1/usuarios/abc"), false);
    assert.equal(consumesWriteQuota("DELETE", "/API/V1/Usuarios/abc/?x=1"), false);
    assert.equal(consumesWriteQuota("POST", "/API/v1/Auth/password/"), false);
    assert.equal(consumesWriteQuota("PATCH", "/api/v1/usuarios/abc"), true);
    assert.equal(consumesWriteQuota("GET", "/api/v1/cuentas"), false);
});

void test("N99 R8: si el almacen de contadores falla, la escritura se permite", async () => {
    const down = () => Promise.reject(new Error("store down"));
    await withQuota({ increment: down, read: down, remove: down }, 1, async (app) => {
        await created(app, "/cuentas", cashAccount("Una"));
        await created(app, "/cuentas", cashAccount("Dos"));
        const limits = await send(app, "GET", "/limites");
        assert.deepEqual(limits.body.writes, { used: 0, limit: 1, resetInSeconds: 0 });
    });
});

void test("N99 R7: cada ruta que escribe queda clasificada como frenada o exenta", async () => {
    const app = await startTestApp();
    try {
        const exempt = collectRoutes(app.app)
            .filter((route) => route.path.startsWith("/api/v1"))
            .flatMap((route) =>
                ["POST", "PUT", "PATCH", "DELETE"]
                    .filter((method) => route.handlers.some((entry) => entry.method === method.toLowerCase()))
                    .filter((method) => !consumesWriteQuota(method, route.path.replace(/:\w+/g, "x")))
                    .map((method) => `${method} ${route.path}`),
            )
            .filter((key) => !key.includes("/api/v1/auth/"))
            .sort();
        assert.deepEqual(exempt, [
            "DELETE /api/v1/usuarios/:id",
            "PATCH /api/v1/notificaciones/:id/leida",
            "PATCH /api/v1/notificaciones/leidas",
            "POST /api/v1/compras-plazos/:id/fecha-asiento/simular",
            "POST /api/v1/compras-plazos/:id/simular",
            "POST /api/v1/compras-plazos/simular",
            "POST /api/v1/invitaciones/consultar",
            "PUT /api/v1/novedades/vista",
        ]);
    } finally {
        await app.close();
    }
});
