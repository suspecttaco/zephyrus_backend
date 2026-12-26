import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { UserRole } from "../src/domain/enums.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import type { Actor, EntitiesApp } from "./support/entities-support.js";

const { HOUSEHOLD_ADMIN, MEMBER, READER } = UserRole;
const PATHS = ["/api/v1/categoriagastos", "/api/v1/categories"] as const;

async function seedNames(app: EntitiesApp, admin: Actor, names: string[]): Promise<void> {
    for (const name of names) assert.equal((await app.call("POST", PATHS[0], admin, { name })).status, 201, name);
}

for (const path of PATHS) {
    void test(`R1 ${path}: listar, crear, duplicado, 400, 401, 403 y detalle`, async () => {
        await withEntities(async (app) => {
            const admin = await app.actor(HOUSEHOLD_ADMIN);
            for (const role of [HOUSEHOLD_ADMIN, MEMBER, READER]) {
                const list = await app.call("GET", path, await app.actor(role));
                assert.equal(list.status, 200, role);
                assert.ok(rows(list.body).length > 0);
            }
            const created = await app.call("POST", path, admin, { name: " Alias Cat " });
            assert.equal(created.status, 201);
            assert.deepEqual(Object.keys(created.body).sort(), ["createdAt", "id", "name", "updatedAt"]);
            assert.equal(created.body.name, "Alias Cat");
            const duplicate = await app.call("POST", path, admin, { name: "ALIAS CAT" });
            assert.equal(duplicate.status, 409);
            assert.equal(errorCode(duplicate), "conflict");
            assert.equal((await app.call("POST", path, admin, { name: "" })).status, 400);
            assert.equal((await app.call("POST", path, admin, { name: "X", extra: 1 })).status, 400);
            assert.equal((await app.call("GET", path)).status, 401);
            assert.equal((await app.call("POST", path, await app.actor(MEMBER), { name: "Z" })).status, 403);
            assert.equal((await app.call("POST", path, await app.actor(READER), { name: "Z" })).status, 403);
            const item = `${path}/${String(created.body.id)}`;
            const detail = await app.call("GET", item, await app.actor(READER));
            assert.equal(detail.status, 200);
            assert.equal(detail.body.id, created.body.id);
            assert.equal((await app.call("GET", `${path}/${randomUUID()}`, admin)).status, 404);
        });
    });

    void test(`R1 ${path}: 405 con Allow y PATCH/DELETE heredados`, async () => {
        await withEntities(async (app) => {
            const admin = await app.actor(HOUSEHOLD_ADMIN);
            const who = await app.actor(MEMBER);
            const collection = await app.call("PUT", path, who, {});
            assert.equal(collection.status, 405);
            assert.equal(collection.headers.get("allow"), "GET, HEAD, POST");
            const created = await app.call("POST", path, admin, { name: "Para editar" });
            const item = `${path}/${String(created.body.id)}`;
            const itemWrongMethod = await app.call("POST", item, who, {});
            assert.equal(itemWrongMethod.status, 405);
            assert.equal(itemWrongMethod.headers.get("allow"), "GET, HEAD, PATCH, DELETE");
            const renamed = await app.call("PATCH", item, admin, { name: "Editada" });
            assert.equal(renamed.status, 200);
            assert.equal(renamed.body.name, "Editada");
            assert.equal((await app.call("DELETE", item, admin)).status, 204);
            assert.equal((await app.call("PUT", path)).status, 401);
        });
    });
}

void test("R1: ambas rutas ven el mismo estado y devuelven el mismo listado", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(HOUSEHOLD_ADMIN);
        await app.call("POST", PATHS[1], admin, { name: "Vista compartida" });
        const [legacy, alias] = await Promise.all(PATHS.map((path) => app.call("GET", `${path}?limit=100`, admin)));
        assert.deepEqual(alias.body, legacy.body);
    });
});

void test("R8: q filtra por subcadena sin distinguir mayúsculas ni acentos, distingue la ñ, con total filtrado", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(HOUSEHOLD_ADMIN);
        await seedNames(app, admin, ["Cañería", "Cañerías del mes", "Zapatos", "Alimentación"]);
        for (const path of PATHS) {
            const names = async (query: string): Promise<unknown[]> =>
                rows((await app.call("GET", `${path}?sortBy=name&order=asc&${query}`, admin)).body).map(
                    (row) => row.name,
                );
            assert.deepEqual(await names("q=CAÑER"), ["Cañería", "Cañerías del mes"]);
            assert.deepEqual(await names("q=%20cañer%20"), ["Cañería", "Cañerías del mes"]);
            assert.deepEqual(await names("q=cañeria"), ["Cañería", "Cañerías del mes"]);
            assert.deepEqual(await names("q=caneria"), []);
            assert.deepEqual(await names("q=alimentacion"), ["Alimentación"]);
            assert.deepEqual(await names("q=ALIMENTACIÓN"), ["Alimentación"]);
            assert.deepEqual(await names("q=%CC%81"), []);
            const paged = await app.call("GET", `${path}?q=cañer&limit=1&page=2&sortBy=name`, admin);
            assert.deepEqual(
                [rows(paged.body).map((row) => row.name), paged.body.total, paged.body.totalPages],
                [["Cañerías del mes"], 2, 2],
            );
            const none = await app.call("GET", `${path}?q=zzz-no-existe`, admin);
            assert.deepEqual([none.status, rows(none.body), none.body.total, none.body.totalPages], [200, [], 0, 0]);
        }
    });
});

void test("R8: los comodines % _ y \\ de q se tratan como texto literal", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(HOUSEHOLD_ADMIN);
        await seedNames(app, admin, ["100% real", "a_b", "axb", "ruta\\sub"]);
        const names = async (q: string): Promise<unknown[]> =>
            rows((await app.call("GET", `${PATHS[1]}?q=${encodeURIComponent(q)}&sortBy=name`, admin)).body).map(
                (row) => row.name,
            );
        assert.deepEqual(await names("%"), ["100% real"]);
        assert.deepEqual(await names("_"), ["a_b"]);
        assert.deepEqual(await names("\\"), ["ruta\\sub"]);
    });
});

void test("R8: q vacío, solo espacios, de más de 100 caracteres o repetido da 400", async () => {
    await withEntities(async (app) => {
        const who = await app.actor(READER);
        for (const query of ["q=", "q=%20%20", `q=${"x".repeat(101)}`, "q=a&q=b"]) {
            const reply = await app.call("GET", `${PATHS[0]}?${query}`, who);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request");
        }
        assert.equal((await app.call("GET", `${PATHS[0]}?q=${"x".repeat(100)}`, who)).status, 200);
    });
});
