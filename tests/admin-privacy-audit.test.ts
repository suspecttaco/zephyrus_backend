import { test } from "node:test";
import assert from "node:assert/strict";
import { rows, startEntitiesApp } from "./support/entities-support.js";
import type { EntitiesApp } from "./support/entities-support.js";
import { SECRETS, SECRET_AMOUNTS, seedPrivacyWorld } from "./support/admin-privacy-world.js";
import type { PrivacyWorld } from "./support/admin-privacy-world.js";

const BASE = "/api/v1/audit-logs";

async function withWorld(run: (world: PrivacyWorld, app: EntitiesApp) => Promise<void>): Promise<void> {
    const app = await startEntitiesApp();
    try {
        await run(await seedPrivacyWorld(app), app);
    } finally {
        await app.close();
    }
}

const entities = (body: Record<string, unknown>): string[] => rows(body).map((item) => String(item.entity));

void test("R2: el administrador no recibe before ni after de cuentas, movimientos ni compras a plazos ajenos", async () => {
    await withWorld(async ({ admin }, app) => {
        const reply = await app.call("GET", `${BASE}?limit=100`, admin);
        assert.equal(reply.status, 200);
        assert.deepEqual([...new Set(entities(reply.body))].sort(), ["expense", "user"]);
        const text = JSON.stringify(reply.body);
        assert.doesNotMatch(text, new RegExp(Object.values(SECRETS).join("|")));
        assert.doesNotMatch(text, new RegExp(Object.values(SECRET_AMOUNTS).join("|")));
    });
});

void test("R2: entidad, entidadId, actor y accion sobre agregados personales ajenos dan 200 con total 0", async () => {
    await withWorld(async ({ admin, ana, anaAccountId, anaPurchaseId }, app) => {
        const queries = [
            "entidad=account",
            "entidad=movement",
            "entidad=installment_purchase",
            `entidadId=${anaAccountId}`,
            `entidadId=${anaPurchaseId}`,
            `actor=${ana.user.id}&entidad=account`,
            "accion=movement.created",
            "accion=installment_purchase.created&sortBy=occurredAt&order=asc",
        ];
        for (const query of queries) {
            const reply = await app.call("GET", `${BASE}?${query}`, admin);
            assert.equal(reply.status, 200, query);
            assert.deepEqual([reply.body.total, reply.body.data], [0, []], query);
        }
    });
});

void test("R2: el administrador ve lo compartido, user.role_changed, sus propias cuentas y las entradas de seguridad", async () => {
    await withWorld(async ({ admin, beto }, app) => {
        assert.equal((await app.call("GET", `${BASE}?accion=user.role_changed`, admin)).body.total, 1);
        assert.equal((await app.call("GET", `${BASE}?entidad=expense`, admin)).body.total, 1);
        const own = await app.call("POST", "/api/v1/accounts", admin, { name: "Cuenta del admin", type: "DEBIT" });
        assert.equal(own.status, 201);
        assert.equal((await app.call("GET", `${BASE}?entidad=account`, admin)).body.total, 1);
        const denied = await app.call("GET", BASE, beto);
        assert.equal(denied.status, 403);
        const security = await app.call("GET", `${BASE}?accion=access.denied`, admin);
        assert.equal(security.body.total, 1);
    });
});

void test("R4: total, totalPages y paginacion cuentan solo lo visible", async () => {
    await withWorld(async ({ admin }, app) => {
        const all = await app.call("GET", `${BASE}?limit=100&order=asc`, admin);
        const total = Number(all.body.total);
        assert.equal(total, rows(all.body).length);
        const first = await app.call("GET", `${BASE}?limit=1&page=1`, admin);
        assert.deepEqual([first.body.total, first.body.totalPages], [total, total]);
    });
});

void test("R2: miembro y lector siguen sin acceso a la bitacora", async () => {
    await withWorld(async ({ ana, world }, app) => {
        assert.equal((await app.call("GET", BASE, ana)).status, 403);
        assert.equal((await app.call("GET", BASE, world.lector)).status, 403);
        assert.equal((await app.call("GET", BASE)).status, 401);
    });
});
