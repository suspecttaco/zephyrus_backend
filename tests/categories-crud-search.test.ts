import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ExpenseCategory } from "../src/domain/entities/expense-category.js";
import { UserRole } from "../src/domain/enums.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import type { EntitiesApp } from "./support/entities-support.js";

const { SYSTEM_ADMIN, MEMBER, READER } = UserRole;
const PATH = "/api/v1/categoriagastos";

async function seedNames(app: EntitiesApp, names: string[]): Promise<void> {
    for (const name of names) {
        await app.repos.expenseCategoryRepository.save(ExpenseCategory.create({ id: randomUUID(), name }));
    }
}

void test("R1: listar y detalle, 401 sin token y 404 para un id inexistente", async () => {
    await withEntities(async (app) => {
        const id = await app.firstCategoryId();
        for (const role of [SYSTEM_ADMIN, MEMBER, READER]) {
            const who = await app.actor(role);
            const list = await app.call("GET", PATH, who);
            assert.equal(list.status, 200, role);
            assert.ok(rows(list.body).length > 0);
            const detail = await app.call("GET", `${PATH}/${id}`, who);
            assert.deepEqual([detail.status, detail.body.id], [200, id]);
        }
        assert.equal((await app.call("GET", PATH)).status, 401);
        assert.equal((await app.call("GET", `${PATH}/${randomUUID()}`, await app.actor())).status, 404);
    });
});

void test("R8: q filtra por subcadena sin distinguir mayúsculas ni acentos, distingue la ñ, con total filtrado", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(SYSTEM_ADMIN);
        await seedNames(app, ["Cañería", "Cañerías del mes", "Zapatos", "Alimentación"]);
        const path = PATH;
        const names = async (query: string): Promise<unknown[]> =>
            rows((await app.call("GET", `${path}?sortBy=name&order=asc&${query}`, admin)).body).map((row) => row.name);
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
    });
});

void test("R8: los comodines % _ y \\ de q se tratan como texto literal", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(SYSTEM_ADMIN);
        await seedNames(app, ["100% real", "a_b", "axb", "ruta\\sub"]);
        const names = async (q: string): Promise<unknown[]> =>
            rows((await app.call("GET", `${PATH}?q=${encodeURIComponent(q)}&sortBy=name`, admin)).body).map(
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
            const reply = await app.call("GET", `${PATH}?${query}`, who);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request");
        }
        assert.equal((await app.call("GET", `${PATH}?q=${"x".repeat(100)}`, who)).status, 200);
    });
});
