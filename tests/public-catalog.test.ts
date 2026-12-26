import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ExpenseCategory } from "../src/domain/entities/expense-category.js";
import { UserRole } from "../src/domain/enums.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { startRbacApp } from "./support/rbac-support.js";
import { startTestAppWith } from "./helpers.js";

const NAMES = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf"];

async function withCatalog(
    names: readonly string[],
    run: (get: (path: string, headers?: Record<string, string>) => Promise<Response>, baseURL: string) => Promise<void>,
): Promise<void> {
    const repos = createMemoryRepositories({ seedCatalog: false });
    for (const name of names)
        await repos.expenseCategoryRepository.save(ExpenseCategory.create({ id: randomUUID(), name }));
    const app = await startTestAppWith(repos, { requestLogging: false });
    try {
        await run((path, headers) => fetch(`${app.baseURL}${path}`, { headers }), app.baseURL);
    } finally {
        await app.close();
    }
}

void test("R4: una colección vacía responde 200 anónimo con el envelope plano", async () => {
    await withCatalog([], async (get) => {
        const response = await get("/api/v1/items?page=1&limit=5");
        assert.equal(response.status, 200);
        assert.match(response.headers.get("content-type") ?? "", /application\/json/);
        assert.deepEqual(await response.json(), { data: [], page: 1, limit: 5, total: 0, totalPages: 0 });
    });
});

void test("R4: pagina un catálogo de varias páginas y expone solo campos del catálogo", async () => {
    await withCatalog(NAMES, async (get) => {
        const first = (await (await get("/api/v1/items?page=1&limit=3&sortBy=name&order=asc")).json()) as {
            data: Record<string, unknown>[];
            total: number;
            totalPages: number;
            page: number;
            limit: number;
        };
        assert.deepEqual(
            first.data.map((item) => item.name),
            ["Alpha", "Bravo", "Charlie"],
        );
        assert.deepEqual([first.page, first.limit, first.total, first.totalPages], [1, 3, 7, 3]);
        assert.deepEqual(Object.keys(first.data[0]).sort(), ["createdAt", "id", "name", "updatedAt"]);

        const last = (await (await get("/api/v1/items?page=3&limit=3&sortBy=name&order=asc")).json()) as {
            data: { name: string }[];
        };
        assert.deepEqual(
            last.data.map((item) => item.name),
            ["Golf"],
        );

        const desc = (await (await get("/api/v1/items?limit=2&sortBy=name&order=desc")).json()) as {
            data: { name: string }[];
        };
        assert.deepEqual(
            desc.data.map((item) => item.name),
            ["Golf", "Foxtrot"],
        );
    });
});

void test("R4: q filtra por nombre", async () => {
    await withCatalog(NAMES, async (get) => {
        const body = (await (await get("/api/v1/items?q=lph")).json()) as { data: { name: string }[]; total: number };
        assert.deepEqual(
            body.data.map((item) => item.name),
            ["Alpha"],
        );
        assert.equal(body.total, 1);
    });
});

void test("N91: q del catálogo público ignora mayúsculas y acentos y distingue la ñ", async () => {
    await withCatalog(["Alimentación", "Cañería", "Jose"], async (get) => {
        for (const [q, expected] of [
            ["alimentacion", ["Alimentación"]],
            ["JÓSÉ", ["Jose"]],
            ["cañeria", ["Cañería"]],
            ["caneria", []],
        ] as const) {
            const response = await get(`/api/v1/items?q=${encodeURIComponent(q)}`);
            assert.equal(response.status, 200, q);
            const body = (await response.json()) as { data: { name: string }[]; total: number };
            assert.deepEqual(
                body.data.map((item) => item.name),
                expected,
                q,
            );
            assert.equal(body.total, expected.length, q);
        }
    });
});

void test("R4: sin parámetros usa los valores por defecto y con el catálogo sembrado responde datos", async () => {
    const app = await startTestAppWith(createMemoryRepositories(), { requestLogging: false });
    try {
        const response = await fetch(`${app.baseURL}/api/v1/items`);
        const body = (await response.json()) as { data: unknown[]; total: number };
        assert.equal(response.status, 200);
        assert.ok(body.total > 0);
        assert.ok(body.data.length > 0);
    } finally {
        await app.close();
    }
});

void test("R6: parámetros inválidos o desconocidos dan 400 con el mismo formato de error que /categoriagastos", async () => {
    await withCatalog(NAMES, async (get) => {
        for (const query of ["limit=0", "limit=101", "page=abc", "page=0", "extra=1", "sortBy=password", "order=up"]) {
            const response = await get(`/api/v1/items?${query}`);
            assert.equal(response.status, 400, query);
            const body = (await response.json()) as { error: { code: string } };
            assert.equal(body.error.code, "invalid_request", query);
        }
    });
});

void test("R5: solo GET y HEAD tienen éxito; el resto da 405 con Allow y no modifica el catálogo", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const app = await startTestAppWith(repos, { requestLogging: false });
    try {
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const response = await fetch(`${app.baseURL}/api/v1/items`, {
                method,
                headers: { "content-type": "application/json" },
                body: method === "DELETE" ? undefined : JSON.stringify({ name: "Hack" }),
            });
            assert.equal(response.status, 405, method);
            assert.equal(response.headers.get("allow"), "GET, HEAD", method);
        }
        assert.equal(
            (await repos.expenseCategoryRepository.list({ page: 1, limit: 10, sortBy: "name", order: "asc" })).total,
            0,
        );
        assert.equal((await fetch(`${app.baseURL}/api/v1/items`, { method: "HEAD" })).status, 200);
    } finally {
        await app.close();
    }
});

void test("R5: no existe detalle anónimo /items/:id", async () => {
    await withCatalog(NAMES, async (get) => {
        const list = (await (await get("/api/v1/items")).json()) as { data: { id: string }[] };
        const response = await get(`/api/v1/items/${list.data[0].id}`);
        assert.equal(response.status, 401);
    });
});

void test("R5: una cabecera Authorization inválida no cambia la respuesta pública", async () => {
    await withCatalog(NAMES, async (get) => {
        const anonymous = await get("/api/v1/items?limit=2&sortBy=name");
        const garbage = await get("/api/v1/items?limit=2&sortBy=name", { authorization: "Bearer basura" });
        assert.equal(garbage.status, 200);
        assert.equal(await garbage.text(), await anonymous.text());
    });
});

void test("R5: las rutas privadas siguen dando 401 sin token y la ruta pública no concede acceso a ellas", async () => {
    const app = await startRbacApp();
    try {
        const admin = await app.addUser(UserRole.HOUSEHOLD_ADMIN);
        const token = await app.tokenOf(admin);
        for (const path of ["/api/v1/usuarios", "/api/v1/categoriagastos", "/api/v1/gastos", "/api/v1/grupohogares"]) {
            const anonymous = await app.send("GET", path);
            assert.equal(anonymous.status, 401, path);
            assert.equal(anonymous.headers.get("www-authenticate"), "Bearer", path);
            assert.notEqual((await app.send("GET", path, { token })).status, 401, `${path} con token`);
        }
        assert.equal((await app.send("GET", "/api/v1/items")).status, 200);
        assert.equal((await app.send("GET", `/api/v1/usuarios/${admin.id}`)).status, 401);
    } finally {
        await app.close();
    }
});
