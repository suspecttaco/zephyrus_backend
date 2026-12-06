import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Expense } from "../src/domain/entities/expense.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import { withEntities } from "./support/entities-support.js";
import type { Body, EntitiesApp } from "./support/entities-support.js";
import { errorCode, rows } from "./support/entities-support.js";
import { testFolio } from "./support/folio.js";

const NOW = new Date("2026-11-20T12:00:00Z");
const clock = { now: () => NOW };

interface Seed {
    label: string;
    amount: number;
    date: string;
    category: "a" | "b";
    createdAt: string;
    deleted?: boolean;
}

const SEEDS: Seed[] = [
    { label: "e1", amount: 100, date: "2026-11-01T05:30:00Z", category: "a", createdAt: "2026-01-01T00:00:01Z" },
    { label: "e2", amount: 300, date: "2026-11-01T06:00:00Z", category: "a", createdAt: "2026-01-01T00:00:02Z" },
    { label: "e3", amount: 200, date: "2026-11-15T12:00:00Z", category: "b", createdAt: "2026-01-01T00:00:03Z" },
    { label: "e4", amount: 200, date: "2026-11-15T12:00:00Z", category: "b", createdAt: "2026-01-01T00:00:03Z" },
    { label: "e5", amount: 50, date: "2025-04-10T12:00:00Z", category: "a", createdAt: "2026-01-01T00:00:05Z" },
    {
        label: "gone",
        amount: 999,
        date: "2026-11-02T12:00:00Z",
        category: "a",
        createdAt: "2026-01-01T00:00:06Z",
        deleted: true,
    },
];

async function scenario(app: EntitiesApp) {
    const ana = await app.actor();
    const lector = await app.actor(UserRole.READER);
    const ajeno = await app.actor();
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
    const group = await app.seedGroup(ana.user, [[lector.user, GroupRole.READER]]);
    const other = await app.seedGroup(ajeno.user);
    const categories = (await app.repos.expenseCategoryRepository.list({ page: 1, limit: 2 })).items;
    const categoryOf = { a: categories[0].id, b: categories[1].id };
    const byLabel = new Map<string, string>();
    for (const seed of SEEDS) {
        const id = randomUUID();
        byLabel.set(seed.label, id);
        const expense = Expense.restore({
            id,
            groupId: group.id,
            folio: testFolio(),
            paidBy: ana.user.id,
            categoryId: categoryOf[seed.category],
            shoppingListId: null,
            description: seed.label,
            notes: null,
            amount: Money.fromCents(seed.amount),
            date: new Date(seed.date),
            createdAt: new Date(seed.createdAt),
            updatedAt: new Date(seed.createdAt),
            deletedAt: seed.deleted ? new Date("2026-02-01T00:00:00Z") : null,
        });
        await app.repos.expenseRepository.save(expense);
    }
    await app.repos.expenseRepository.save(
        Expense.create({
            id: randomUUID(),
            groupId: other.id,
            folio: testFolio(),
            paidBy: ajeno.user.id,
            categoryId: categoryOf.a,
            description: "otro hogar",
            amountInCents: 1,
            date: new Date("2026-11-10T12:00:00Z"),
        }),
    );
    const labels = (body: Body): string[] =>
        rows(body).map((row) => [...byLabel].find(([, id]) => id === row.id)?.[0] ?? String(row.description));
    const list = (query: string, who = ana) => app.call("GET", `/api/v1/gastos?grupo=${group.id}${query}`, who);
    return { ana, lector, ajeno, admin, group, other, categoryOf, byLabel, labels, list };
}

void test("sin filtros devuelve los gastos activos del hogar con fecha descendente y desempate por inserción", async () => {
    await withEntities(async (app) => {
        const { list, labels } = await scenario(app);
        const reply = await list("");
        assert.equal(reply.status, 200);
        assert.deepEqual(labels(reply.body), ["e4", "e3", "e2", "e1", "e5"]);
        assert.deepEqual([reply.body.page, reply.body.limit, reply.body.total, reply.body.totalPages], [1, 20, 5, 1]);
        assert.equal(reply.headers.get("cache-control"), "no-store");
    }, clock);
});

void test("mes con formato AAAA-MM filtra por el mes de la zona de negocio, con límites exactos", async () => {
    await withEntities(async (app) => {
        const { list, labels } = await scenario(app);
        assert.deepEqual(labels((await list("&mes=2026-11")).body), ["e4", "e3", "e2"]);
        assert.deepEqual(labels((await list("&mes=2026-10")).body), ["e1"]);
        assert.deepEqual(labels((await list("&mes=2025-04")).body), ["e5"]);
        const empty = await list("&mes=2024-02");
        assert.deepEqual(
            [empty.status, rows(empty.body).length, empty.body.total, empty.body.totalPages],
            [200, 0, 0, 0],
        );
    }, clock);
});

void test("mes entero usa el año en curso del reloj", async () => {
    await withEntities(async (app) => {
        const { list, labels } = await scenario(app);
        assert.deepEqual(labels((await list("&mes=11")).body), ["e4", "e3", "e2"]);
        assert.deepEqual(labels((await list("&mes=10")).body), ["e1"]);
        assert.equal((await list("&mes=4")).body.total, 0);
    }, clock);

    await withEntities(
        async (app) => {
            const { list, labels } = await scenario(app);
            assert.deepEqual(labels((await list("&mes=04")).body), ["e5"]);
        },
        { now: () => new Date("2025-06-01T12:00:00Z") },
    );
});

void test("categoria, mes y rango se combinan con AND", async () => {
    await withEntities(async (app) => {
        const { list, labels, categoryOf } = await scenario(app);
        assert.deepEqual(labels((await list(`&categoria=${categoryOf.a}`)).body), ["e2", "e1", "e5"]);
        assert.deepEqual(labels((await list(`&categoria=${categoryOf.b}`)).body), ["e4", "e3"]);
        assert.deepEqual(labels((await list(`&categoria=${categoryOf.a}&mes=2026-11`)).body), ["e2"]);
        const range = `&from=${encodeURIComponent("2026-11-01T06:00:00Z")}&to=${encodeURIComponent("2026-11-15T12:00:00Z")}`;
        assert.deepEqual(labels((await list(range)).body), ["e2"]);
        assert.equal((await list(`&categoria=${randomUUID()}`)).body.total, 0);
    }, clock);
});

void test("sortBy y order ordenan por cada campo permitido en ambas direcciones", async () => {
    await withEntities(async (app) => {
        const { list, labels } = await scenario(app);
        assert.deepEqual(labels((await list("&sortBy=amountInCents&order=ASC")).body), ["e5", "e1", "e3", "e4", "e2"]);
        assert.deepEqual(labels((await list("&sortBy=amountInCents&order=DESC")).body), ["e2", "e4", "e3", "e1", "e5"]);
        assert.deepEqual(labels((await list("&sortBy=date&order=asc")).body), ["e5", "e1", "e2", "e3", "e4"]);
        assert.deepEqual(labels((await list("&sortBy=createdAt&order=ASC")).body), ["e1", "e2", "e3", "e4", "e5"]);
        assert.deepEqual(labels((await list("&sortBy=createdAt&order=desc")).body), ["e5", "e4", "e3", "e2", "e1"]);
        const byId = rows((await list("&sortBy=id&order=ASC")).body).map((row) => String(row.id));
        assert.deepEqual(byId, [...byId].sort());
        const byIdDesc = rows((await list("&sortBy=id&order=DESC")).body).map((row) => String(row.id));
        assert.deepEqual(byIdDesc, [...byId].reverse());
    }, clock);
});

void test("la paginación devuelve total y totalPages constantes y una página vacía fuera de rango", async () => {
    await withEntities(async (app) => {
        const { list, labels } = await scenario(app);
        const first = await list("&limit=2&page=1");
        const middle = await list("&limit=2&page=2");
        const last = await list("&limit=2&page=3");
        assert.deepEqual(
            [labels(first.body), labels(middle.body), labels(last.body)],
            [["e4", "e3"], ["e2", "e1"], ["e5"]],
        );
        for (const reply of [first, middle, last])
            assert.deepEqual([reply.body.total, reply.body.totalPages, reply.body.limit], [5, 3, 2]);
        const beyond = await list("&limit=2&page=4");
        assert.deepEqual(
            [beyond.status, rows(beyond.body).length, beyond.body.total, beyond.body.totalPages, beyond.body.page],
            [200, 0, 5, 3, 4],
        );
        assert.equal(rows((await list("&limit=1")).body).length, 1);
        assert.equal((await list("&limit=100")).status, 200);
        assert.equal((await list("&limit=100&page=10000")).status, 200);
    }, clock);
});

void test("una consulta mal formada responde 400 con detalles y sin repetir los valores enviados", async () => {
    await withEntities(async (app) => {
        const { list, group, ana } = await scenario(app);
        const invalid = [
            "&limit=0",
            "&limit=101",
            "&limit=abc",
            "&limit=1e1",
            "&page=0",
            "&page=10001",
            "&page=1&page=2",
            "&mes=13",
            "&mes=0",
            "&mes=2026-13",
            "&mes=2026-1",
            "&mes=abril",
            "&mes=",
            "&mes=2026-11&from=2026-11-01T00:00:00Z",
            "&from=2026-11-02T00:00:00Z&to=2026-11-01T00:00:00Z",
            "&from=ayer",
            "&categoria=1",
            "&categoryId=1",
            "&sortBy=fecha",
            "&sortBy=fecha;DROP",
            "&sortBy=description",
            "&order=up",
            "&order=Asc",
            "&q=algo",
        ];
        for (const query of invalid) {
            const reply = await list(query);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request", query);
            const details = (reply.body.error as Body).details as Body[];
            assert.ok(details.length > 0, query);
        }
        const probe = await list("&sortBy=SECRETO-123&mes=SECRETO-456");
        assert.doesNotMatch(JSON.stringify(probe.body), /SECRETO/);
        for (const path of [
            "/api/v1/gastos",
            "/api/v1/gastos?grupo=1",
            `/api/v1/gastos?groupId=${group.id}`,
            `/api/v1/gastos?grupo=${group.id}&grupo=${group.id}`,
        ]) {
            assert.equal((await app.call("GET", path, ana)).status, 400, path);
        }
        const again = await list("&limit=0");
        assert.deepEqual(again.body, (await list("&limit=0")).body);
    }, clock);
});

void test("el orden de validación es autenticación, permiso, consulta y pertenencia al hogar", async () => {
    await withEntities(async (app) => {
        const { ana, lector, ajeno, admin, group, other } = await scenario(app);
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${group.id}`)).status, 401);
        assert.equal((await app.call("GET", "/api/v1/gastos?grupo=1")).status, 401);
        assert.equal((await app.call("GET", "/api/v1/gastos")).status, 401);

        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${group.id}`, lector)).status, 200);
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${group.id}`, ana)).status, 200);
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${group.id}`, admin)).status, 200);

        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${group.id}`, ajeno)).status, 403);
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${randomUUID()}`, ajeno)).status, 403);
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${other.id}&limit=0`, ana)).status, 400);
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${other.id}`, ana)).status, 403);
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${other.id}`, admin)).status, 200);
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${randomUUID()}`, admin)).status, 404);
        assert.equal((await app.call("GET", "/api/v1/gastos?grupo=1", admin)).status, 400);
    }, clock);
});

void test("un hogar eliminado responde 404 a un miembro", async () => {
    await withEntities(async (app) => {
        const { ana, group } = await scenario(app);
        await app.repos.groupRepository.softDelete(group.id, new Date());
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${group.id}`, ana)).status, 404);
    }, clock);
});
