import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { UserRole } from "../src/domain/enums.js";
import { rows, withEntities } from "./support/entities-support.js";

const { SYSTEM_ADMIN, MEMBER, READER } = UserRole;

void test("los tres roles leen el catálogo y su detalle; sin token da 401", async () => {
    await withEntities(async (app) => {
        const id = await app.firstCategoryId();
        for (const role of [SYSTEM_ADMIN, MEMBER, READER]) {
            const who = await app.actor(role);
            const list = await app.call("GET", "/api/v1/categoriagastos", who);
            assert.equal(list.status, 200, role);
            assert.ok(rows(list.body).length > 0);
            assert.deepEqual(Object.keys(rows(list.body)[0]).sort(), ["createdAt", "id", "name", "updatedAt"]);
            assert.equal((await app.call("GET", `/api/v1/categoriagastos/${id}`, who)).status, 200);
        }
        assert.equal((await app.call("GET", "/api/v1/categoriagastos")).status, 401);
    });
});

void test("el listado de categorías pagina y rechaza parámetros inválidos con 400", async () => {
    await withEntities(async (app) => {
        const who = await app.actor();
        const first = await app.call("GET", "/api/v1/categoriagastos?limit=2", who);
        assert.equal(rows(first.body).length, 2);
        assert.equal(first.body.totalPages, Math.ceil(Number(first.body.total) / 2));
        assert.equal((await app.call("GET", "/api/v1/categoriagastos?limit=0", who)).status, 400);
        assert.equal((await app.call("GET", "/api/v1/categoriagastos?x=1", who)).status, 400);
    });
});

void test("el detalle de una categoría inexistente o con id que no es UUID da 404", async () => {
    await withEntities(async (app) => {
        const who = await app.actor();
        assert.equal((await app.call("GET", `/api/v1/categoriagastos/${randomUUID()}`, who)).status, 404);
        assert.equal((await app.call("GET", "/api/v1/categoriagastos/1", who)).status, 404);
    });
});

void test("N101 R20: el catálogo global no se escribe: 405 con Allow de solo lectura para cualquier rol", async () => {
    await withEntities(async (app) => {
        const item = `/api/v1/categoriagastos/${await app.firstCategoryId()}`;
        for (const role of [SYSTEM_ADMIN, MEMBER, READER]) {
            const who = await app.actor(role);
            for (const [method, path] of [
                ["POST", "/api/v1/categoriagastos"],
                ["PUT", "/api/v1/categoriagastos"],
                ["PATCH", item],
                ["DELETE", item],
            ]) {
                const reply = await app.call(method, path, who, { name: "Otra" });
                assert.deepEqual([reply.status, reply.headers.get("allow")], [405, "GET, HEAD"], `${method} ${role}`);
            }
        }
        assert.equal((await app.call("POST", "/api/v1/categoriagastos", undefined, { name: "Otra" })).status, 401);
    });
});
