import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { UserRole } from "../src/domain/enums.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";

const { HOUSEHOLD_ADMIN, MEMBER, READER } = UserRole;

void test("los tres roles leen el catálogo y su detalle; sin token da 401", async () => {
    await withEntities(async (app) => {
        const id = await app.firstCategoryId();
        for (const role of [HOUSEHOLD_ADMIN, MEMBER, READER]) {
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

void test("solo el administrador global crea, renombra y borra categorías; Miembro y Lector reciben 403", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(HOUSEHOLD_ADMIN);
        const created = await app.call("POST", "/api/v1/categoriagastos", admin, { name: " Mascotas " });
        assert.equal(created.status, 201);
        assert.equal(created.body.name, "Mascotas");
        const path = `/api/v1/categoriagastos/${String(created.body.id)}`;

        for (const role of [MEMBER, READER]) {
            const who = await app.actor(role);
            assert.equal((await app.call("POST", "/api/v1/categoriagastos", who, { name: "Otra" })).status, 403);
            assert.equal((await app.call("PATCH", path, who, { name: "Otra" })).status, 403);
            assert.equal((await app.call("DELETE", path, who)).status, 403);
        }
        const renamed = await app.call("PATCH", path, admin, { name: "Animales" });
        assert.equal(renamed.status, 200);
        assert.equal(renamed.body.name, "Animales");
        assert.equal((await app.call("DELETE", path, admin)).status, 204);
        assert.equal((await app.call("GET", path, admin)).status, 404);
        assert.equal((await app.call("DELETE", path, admin)).status, 404);
    });
});

void test("crear o renombrar a un nombre repetido, aunque cambie la capitalización, da 409", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(HOUSEHOLD_ADMIN);
        const first = await app.call("POST", "/api/v1/categoriagastos", admin, { name: "Mascotas" });
        const second = await app.call("POST", "/api/v1/categoriagastos", admin, { name: "Viajes" });
        assert.equal((await app.call("POST", "/api/v1/categoriagastos", admin, { name: "MASCOTAS" })).status, 409);
        const clash = await app.call("PATCH", `/api/v1/categoriagastos/${String(second.body.id)}`, admin, {
            name: "mascotas",
        });
        assert.equal(clash.status, 409);
        assert.equal(errorCode(clash), "conflict");
        const same = await app.call("PATCH", `/api/v1/categoriagastos/${String(first.body.id)}`, admin, {
            name: "MASCOTAS",
        });
        assert.equal(same.status, 200);
    });
});

void test("el cuerpo de una categoría se valida con 400", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(HOUSEHOLD_ADMIN);
        for (const body of [{}, { name: "" }, { name: "x".repeat(201) }, { name: "A", extra: true }, { name: 3 }]) {
            const reply = await app.call("POST", "/api/v1/categoriagastos", admin, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
        }
        assert.equal(
            (await app.call("PATCH", `/api/v1/categoriagastos/${await app.firstCategoryId()}`, admin, {})).status,
            400,
        );
    });
});

void test("borrar una categoría usada por gastos activos o eliminados da 409 y sin dependientes da 204", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(HOUSEHOLD_ADMIN);
        const ana = await app.actor();
        const group = await app.seedGroup(ana.user);
        const category = await app.call("POST", "/api/v1/categoriagastos", admin, { name: "Gimnasio" });
        const path = `/api/v1/categoriagastos/${String(category.body.id)}`;
        const expense = await app.seedExpense({
            group,
            paidBy: ana.user,
            split: [[ana.user, 1000]],
            categoryId: String(category.body.id),
        });

        assert.equal((await app.call("DELETE", path, admin)).status, 409);
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${expense.id}`, ana)).status, 204);
        assert.equal((await app.call("DELETE", path, admin)).status, 409);
        assert.ok(await app.repos.expenseCategoryRepository.findById(String(category.body.id)));
    });
});

void test("los métodos no admitidos de categorías responden 405 con Allow tras autorizar", async () => {
    await withEntities(async (app) => {
        const who = await app.actor(MEMBER);
        const collection = await app.call("PUT", "/api/v1/categoriagastos", who, {});
        assert.equal(collection.status, 405);
        assert.equal(collection.headers.get("allow"), "GET, HEAD, POST");
        const item = await app.call("POST", `/api/v1/categoriagastos/${await app.firstCategoryId()}`, who, {});
        assert.equal(item.status, 405);
        assert.equal(item.headers.get("allow"), "GET, HEAD, PATCH, DELETE");
        assert.equal((await app.call("PUT", "/api/v1/categoriagastos")).status, 401);
    });
});
