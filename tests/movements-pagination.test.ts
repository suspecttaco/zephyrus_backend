import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Movement } from "../src/domain/entities/movement.js";
import { AccountType, MovementCategory, MovementType, UserRole } from "../src/domain/enums.js";
import { seedAccount } from "./helpers.js";
import { withAuthedApp } from "./support/authed-app.js";
import type { AuthedApp, Session } from "./support/authed-app.js";

interface MovementDto {
    id: string;
    type: string;
    amountInCents: number;
    category: string | null;
    date: string;
}

interface PageDto {
    data: MovementDto[];
    page: number;
    limit: number;
    total: number;
    totalPages: number;
}

interface Seed {
    amount: number;
    date: string;
    createdAt?: string;
    type?: MovementType;
    category?: MovementCategory | null;
    destinationAccountId?: string;
}

async function account(app: AuthedApp, session?: Session): Promise<string> {
    const reply = await app.api("/cuentas", {
        method: "POST",
        token: session?.token,
        body: { name: "Cuenta", type: "CASH" },
    });
    return ((await reply.json()) as { id: string }).id;
}

async function seed(app: AuthedApp, accountId: string, seeds: Seed[]): Promise<string[]> {
    const ids: string[] = [];
    for (const item of seeds) {
        const movement = Movement.create({
            id: randomUUID(),
            accountId,
            destinationAccountId: item.destinationAccountId,
            type: item.type ?? MovementType.EXPENSE,
            amountInCents: item.amount,
            category: item.category === undefined ? MovementCategory.GROCERIES : item.category,
            description: "m",
            date: new Date(item.date),
            createdAt: new Date(item.createdAt ?? item.date),
        });
        await app.repos.movementRepository.save(movement);
        ids.push(movement.id);
    }
    return ids;
}

async function page(app: AuthedApp, accountId: string, query = "", token?: string): Promise<PageDto> {
    const reply = await app.api(`/cuentas/${accountId}/movimientos${query}`, { token });
    assert.equal(reply.status, 200, query);
    return (await reply.json()) as PageDto;
}

const idsOf = (body: PageDto): string[] => body.data.map((movement) => movement.id);

const bulk = (count: number): Seed[] =>
    Array.from({ length: count }, (_, index) => ({
        amount: index + 1,
        date: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    }));

void test("la cuenta con 45 movimientos se reparte en tres páginas con total constante", async () => {
    await withAuthedApp(async (app) => {
        const accountId = await account(app);
        await seed(app, accountId, bulk(45));
        const first = await page(app, accountId);
        const second = await page(app, accountId, "?page=2");
        const third = await page(app, accountId, "?page=3");

        assert.deepEqual(
            [first, second, third].map(({ page: p, limit, total, totalPages }) => [p, limit, total, totalPages]),
            [
                [1, 20, 45, 3],
                [2, 20, 45, 3],
                [3, 20, 45, 3],
            ],
        );
        assert.deepEqual(
            [first, second, third].map((body) => body.data.length),
            [20, 20, 5],
        );
        assert.equal(new Set([...idsOf(first), ...idsOf(second), ...idsOf(third)]).size, 45);
    });
});

void test("la cuenta sin movimientos responde una página vacía", async () => {
    await withAuthedApp(async (app) => {
        const accountId = await account(app);
        assert.deepEqual(await page(app, accountId), { data: [], page: 1, limit: 20, total: 0, totalPages: 0 });
    });
});

void test("una página fuera de rango responde 200 vacío con el total correcto", async () => {
    await withAuthedApp(async (app) => {
        const accountId = await account(app);
        await seed(app, accountId, bulk(3));
        const body = await page(app, accountId, "?page=9&limit=2");
        assert.deepEqual(body, { data: [], page: 9, limit: 2, total: 3, totalPages: 2 });
    });
});

void test("limit acepta 1 y 100 y rechaza 0 y 101", async () => {
    await withAuthedApp(async (app) => {
        const accountId = await account(app);
        await seed(app, accountId, bulk(3));
        assert.equal((await page(app, accountId, "?limit=1")).data.length, 1);
        assert.equal((await page(app, accountId, "?limit=100")).data.length, 3);
        for (const query of ["?limit=0", "?limit=101"]) {
            assert.equal((await app.api(`/cuentas/${accountId}/movimientos${query}`)).status, 400, query);
        }
    });
});

void test("los parámetros inválidos responden 400 invalid_request sin eco del valor", async () => {
    await withAuthedApp(async (app) => {
        const accountId = await account(app);
        const invalid = [
            "?page=0",
            "?page=10001",
            "?page=-1",
            "?page=1.5",
            "?limit=abc",
            "?limit=1e1",
            "?limit=%201",
            "?limit=%2B5",
            "?page=1&page=2",
            "?sortBy=fecha",
            "?sortBy=date;DROP",
            "?sortBy=amountInCents&sortBy=id",
            "?order=sideways",
            "?order=Asc",
            "?type=income",
            "?type=TRANSFER&type=INCOME",
            "?category=FOO",
            "?from=ayer",
            "?to=2026-13-45",
            "?from=2026-05-02T00:00:00Z&to=2026-05-02T00:00:00Z",
            "?from=2026-05-03T00:00:00Z&to=2026-05-02T00:00:00Z",
            "?groupId=x",
            "?search=texto",
            "?Page=1",
        ];
        for (const query of invalid) {
            const reply = await app.api(`/cuentas/${accountId}/movimientos${query}`);
            const text = await reply.text();
            assert.equal(reply.status, 400, query);
            const body = JSON.parse(text) as { error: { code: string; details?: unknown[] } };
            assert.equal(body.error.code, "invalid_request", query);
            assert.ok(Array.isArray(body.error.details) && body.error.details.length > 0, query);
            assert.ok(!text.includes("DROP") && !text.includes("ayer") && !text.includes("abc"), query);
        }
    });
});

void test("sin parámetros ordena por fecha descendente y desempata por inserción en la misma dirección", async () => {
    await withAuthedApp(async (app) => {
        const accountId = await account(app);
        const [a, b, c, d] = await seed(app, accountId, [
            { amount: 1, date: "2026-03-01T00:00:00.000Z" },
            { amount: 2, date: "2026-03-01T00:00:00.000Z" },
            { amount: 3, date: "2026-02-01T00:00:00.000Z" },
            { amount: 4, date: "2026-04-01T00:00:00.000Z" },
        ]);
        assert.deepEqual(idsOf(await page(app, accountId)), [d, b, a, c]);
        assert.deepEqual(idsOf(await page(app, accountId, "?order=asc")), [c, a, b, d]);
        assert.deepEqual(idsOf(await page(app, accountId, "?order=ASC")), [c, a, b, d]);
        assert.deepEqual(idsOf(await page(app, accountId, "?order=DESC")), [d, b, a, c]);
    });
});

void test("sortBy ordena por amountInCents, createdAt e id en ambas direcciones", async () => {
    await withAuthedApp(async (app) => {
        const accountId = await account(app);
        const [a, b, c, d] = await seed(app, accountId, [
            { amount: 300, date: "2026-03-01T00:00:00.000Z", createdAt: "2026-03-01T00:00:00.000Z" },
            { amount: 100, date: "2026-03-01T00:00:00.000Z", createdAt: "2026-03-02T00:00:00.000Z" },
            { amount: 300, date: "2026-02-01T00:00:00.000Z", createdAt: "2026-03-02T00:00:00.000Z" },
            { amount: 200, date: "2026-04-01T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z" },
        ]);
        const sorted = [a, b, c, d].sort();
        assert.deepEqual(idsOf(await page(app, accountId, "?sortBy=amountInCents&order=asc")), [b, d, a, c]);
        assert.deepEqual(idsOf(await page(app, accountId, "?sortBy=amountInCents&order=desc")), [c, a, d, b]);
        assert.deepEqual(idsOf(await page(app, accountId, "?sortBy=createdAt&order=asc")), [d, a, b, c]);
        assert.deepEqual(idsOf(await page(app, accountId, "?sortBy=createdAt&order=desc")), [c, b, a, d]);
        assert.deepEqual(idsOf(await page(app, accountId, "?sortBy=id&order=asc")), sorted);
        assert.deepEqual(idsOf(await page(app, accountId, "?sortBy=id&order=desc")), [...sorted].reverse());
        assert.deepEqual(idsOf(await page(app, accountId, "?sortBy=date&order=asc")), [c, a, b, d]);
    });
});

void test("los filtros type y category se combinan con AND y un filtro sin coincidencias da total 0", async () => {
    await withAuthedApp(async (app) => {
        const accountId = await account(app);
        const [food, fun, income] = await seed(app, accountId, [
            { amount: 1, date: "2026-05-01T00:00:00.000Z", category: MovementCategory.GROCERIES },
            { amount: 2, date: "2026-05-02T00:00:00.000Z", category: MovementCategory.ENTERTAINMENT },
            {
                amount: 3,
                date: "2026-05-03T00:00:00.000Z",
                type: MovementType.INCOME,
                category: MovementCategory.GROCERIES,
            },
        ]);
        assert.deepEqual(idsOf(await page(app, accountId, "?type=EXPENSE&order=asc")), [food, fun]);
        assert.deepEqual(idsOf(await page(app, accountId, "?category=GROCERIES&order=asc")), [food, income]);
        assert.deepEqual(idsOf(await page(app, accountId, "?type=EXPENSE&category=GROCERIES")), [food]);
        assert.deepEqual(await page(app, accountId, "?type=TRANSFER"), {
            data: [],
            page: 1,
            limit: 20,
            total: 0,
            totalPages: 0,
        });
    });
});

void test("from se incluye y to se excluye en el intervalo de fechas", async () => {
    await withAuthedApp(async (app) => {
        const accountId = await account(app);
        const [a, b, c] = await seed(app, accountId, [
            { amount: 1, date: "2026-05-01T00:00:00.000Z" },
            { amount: 2, date: "2026-05-02T00:00:00.000Z" },
            { amount: 3, date: "2026-05-03T00:00:00.000Z" },
        ]);
        const range = (from: string, to: string) =>
            page(app, accountId, `?order=asc&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
        assert.deepEqual(idsOf(await range("2026-05-01T00:00:00.000Z", "2026-05-03T00:00:00.000Z")), [a, b]);
        assert.deepEqual(idsOf(await range("2026-05-02T00:00:00.000Z", "2026-05-04T00:00:00.000Z")), [b, c]);
        assert.deepEqual(idsOf(await page(app, accountId, "?order=asc&from=2026-05-03T00:00:00Z")), [c]);
        assert.deepEqual(idsOf(await page(app, accountId, "?order=asc&to=2026-05-02T00:00:00Z")), [a]);
        const body = await range("2026-06-01T00:00:00.000Z", "2026-07-01T00:00:00.000Z");
        assert.equal(body.total, 0);
    });
});

void test("las transferencias aparecen en la cuenta de origen y en la de destino y se filtran por type", async () => {
    await withAuthedApp(async (app) => {
        const source = await account(app);
        const target = await account(app);
        const [transfer] = await seed(app, source, [
            {
                amount: 500,
                date: "2026-05-01T00:00:00.000Z",
                type: MovementType.TRANSFER,
                category: null,
                destinationAccountId: target,
            },
        ]);
        const [income] = await seed(app, target, [
            { amount: 900, date: "2026-05-02T00:00:00.000Z", type: MovementType.INCOME },
        ]);
        assert.deepEqual(idsOf(await page(app, source)), [transfer]);
        assert.deepEqual(idsOf(await page(app, target)), [income, transfer]);
        assert.deepEqual(idsOf(await page(app, target, "?type=TRANSFER")), [transfer]);
        assert.deepEqual(idsOf(await page(app, source, "?type=TRANSFER")), [transfer]);
    });
});

void test("el listado refleja de inmediato el alta, la edición y el borrado con Cache-Control no-store", async () => {
    await withAuthedApp(async (app) => {
        const accountId = await account(app);
        const other = await account(app);
        const created = await app.api(`/cuentas/${accountId}/movimientos`, {
            method: "POST",
            body: { type: "INCOME", amountInCents: 1000, description: "alta" },
        });
        const id = ((await created.json()) as { id: string }).id;
        const reply = await app.api(`/cuentas/${accountId}/movimientos`);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(idsOf((await reply.json()) as PageDto), [id]);

        const moved = await app.api(`/cuentas/${accountId}/movimientos/${id}`, {
            method: "PUT",
            body: {
                type: "INCOME",
                amountInCents: 1000,
                accountId: other,
                description: "alta",
                date: "2026-01-01T00:00:00.000Z",
            },
        });
        assert.equal(moved.status, 200);
        assert.equal((await page(app, accountId)).total, 0);
        const inOther = await page(app, other);
        assert.deepEqual([inOther.total, inOther.data[0]?.date], [1, "2026-01-01T00:00:00.000Z"]);

        assert.equal((await app.api(`/cuentas/${other}/movimientos/${id}`, { method: "DELETE" })).status, 204);
        assert.equal((await page(app, other)).total, 0);
    });
});

void test("POST con consulta sigue rechazado con 400 y PATCH, PUT y DELETE dan 405 con Allow", async () => {
    await withAuthedApp(async (app) => {
        const accountId = await account(app);
        const post = await app.api(`/cuentas/${accountId}/movimientos?page=1`, {
            method: "POST",
            body: { type: "INCOME", amountInCents: 100, description: "x" },
        });
        assert.equal(post.status, 400);
        for (const method of ["PATCH", "PUT", "DELETE"]) {
            const reply = await app.api(`/cuentas/${accountId}/movimientos`, { method });
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "GET, HEAD, POST");
        }
        const head = await app.api(`/cuentas/${accountId}/movimientos?limit=5`, { method: "HEAD" });
        assert.equal(head.status, 200);
    });
});

void test("cada usuario solo ve y cuenta los movimientos de su propia cuenta al ordenar y filtrar", async () => {
    await withAuthedApp(async (app) => {
        const stranger = await app.session();
        const mine = await account(app);
        const theirs = await account(app, stranger);
        const [own] = await seed(app, mine, [{ amount: 1, date: "2026-05-01T00:00:00.000Z" }]);
        const foreign = await seed(app, theirs, [
            { amount: 9, date: "2026-05-02T00:00:00.000Z" },
            { amount: 8, date: "2026-05-03T00:00:00.000Z", type: MovementType.INCOME },
        ]);
        const query = "?sortBy=amountInCents&order=desc&type=EXPENSE&page=1&limit=1";
        const ownPage = await page(app, mine, query);
        assert.deepEqual([idsOf(ownPage), ownPage.total], [[own], 1]);
        const theirPage = await page(app, theirs, query, stranger.token);
        assert.deepEqual([idsOf(theirPage), theirPage.total], [[foreign[0]], 1]);

        const crossed = await app.api(`/cuentas/${theirs}/movimientos${query}`);
        assert.equal(crossed.status, 404);
        const admin = await app.session(UserRole.HOUSEHOLD_ADMIN);
        assert.equal((await app.api(`/cuentas/${theirs}/movimientos`, { token: admin.token })).status, 404);
        assert.equal((await app.api(`/cuentas/${randomUUID()}/movimientos`)).status, 404);
        assert.equal((await app.api(`/cuentas/no-es-uuid/movimientos`)).status, 404);
    });
});

void test("una consulta inválida responde 400 antes que 404 y sin sesión responde 401", async () => {
    await withAuthedApp(async (app) => {
        const stranger = await app.session();
        const theirs = await account(app, stranger);
        assert.equal((await app.api(`/cuentas/${theirs}/movimientos?limit=0`)).status, 400);
        assert.equal((await app.api(`/cuentas/${theirs}/movimientos?limit=5`, { token: null })).status, 401);
    });
});

void test("un lector pagina los movimientos de su propia cuenta", async () => {
    await withAuthedApp(async (app) => {
        const reader = await app.session(UserRole.READER);
        const own = (await seedAccount(app.repos, { userId: reader.user.id, name: "Lectura", type: AccountType.CASH }))
            .id;
        await seed(app, own, bulk(3));
        const body = await page(app, own, "?limit=2&sortBy=amountInCents&order=asc", reader.token);
        assert.deepEqual(
            [body.total, body.totalPages, body.data.map((movement) => movement.amountInCents)],
            [3, 2, [1, 2]],
        );
    });
});
