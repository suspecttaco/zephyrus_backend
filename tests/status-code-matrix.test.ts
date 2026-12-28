import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole } from "../src/domain/enums.js";
import { TransactionRetriesExhaustedError } from "../src/domain/errors.js";
import { withEntities } from "./support/entities-support.js";
import type { Actor } from "./support/entities-support.js";
import { withCardPaymentWorld } from "./support/card-payment-http.js";
import { withInstallmentWorld } from "./support/installment-http.js";
import { withInvestmentWorld } from "./support/investment-http.js";
import { withLoanWorld } from "./support/loan-http.js";
import { withShoppingListWorld } from "./support/shopping-list-http.js";

const REQUIRED = [200, 201, 400, 401, 403, 404, 409, 422];

interface Case {
    name: string;
    route: string;
    expected: number;
    run: () => Promise<{ status: number; body: Record<string, unknown> }>;
}

void test("la matriz de códigos del plan se observa en gastos, balance y saldar", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const lector = await app.actor();
        const group = await app.seedGroup(ana.user, [
            [beto.user, GroupRole.MEMBER],
            [lector.user, GroupRole.READER],
        ]);
        const categoryId = await app.firstCategoryId();
        const gone = await app.seedGroup(ana.user);
        const goneExpense = await app.seedExpense({ group: gone, paidBy: ana.user });
        await app.repos.groupRepository.softDelete(gone.id, new Date());
        const expenseBody = (overrides: Record<string, unknown> = {}) => ({
            groupId: group.id,
            categoryId,
            description: "Compra",
            amountInCents: 300,
            split: [
                { userId: ana.user.id, amountInCents: 200 },
                { userId: beto.user.id, amountInCents: 100 },
            ],
            ...overrides,
        });
        const saldarBody = (amountInCents: number, overrides: Record<string, unknown> = {}) => ({
            groupId: group.id,
            fromUserId: beto.user.id,
            toUserId: ana.user.id,
            amountInCents,
            ...overrides,
        });
        const call = (method: string, path: string, who?: Actor, body?: unknown) => app.call(method, path, who, body);
        let expenseId = "";

        const cases: Case[] = [
            {
                name: "crear gasto",
                route: "POST /gastos",
                expected: 201,
                run: async () => {
                    const reply = await call("POST", "/api/v1/gastos", ana, expenseBody());
                    expenseId = String(reply.body.id);
                    return reply;
                },
            },
            {
                name: "crear gasto sin cuerpo valido",
                route: "POST /gastos",
                expected: 400,
                run: () => call("POST", "/api/v1/gastos", ana, {}),
            },
            {
                name: "crear gasto sin token",
                route: "POST /gastos",
                expected: 401,
                run: () => call("POST", "/api/v1/gastos", undefined, expenseBody()),
            },
            {
                name: "crear gasto como lector del hogar",
                route: "POST /gastos",
                expected: 403,
                run: () => call("POST", "/api/v1/gastos", lector, expenseBody()),
            },
            {
                name: "crear gasto con reparto que no suma",
                route: "POST /gastos",
                expected: 422,
                run: () =>
                    call(
                        "POST",
                        "/api/v1/gastos",
                        ana,
                        expenseBody({ split: [{ userId: ana.user.id, amountInCents: 1 }] }),
                    ),
            },
            {
                name: "listar gastos",
                route: "GET /gastos",
                expected: 200,
                run: () => call("GET", `/api/v1/gastos?grupo=${group.id}`, lector),
            },
            {
                name: "listar gastos sin grupo",
                route: "GET /gastos",
                expected: 400,
                run: () => call("GET", "/api/v1/gastos", ana),
            },
            {
                name: "listar gastos sin token",
                route: "GET /gastos",
                expected: 401,
                run: () => call("GET", `/api/v1/gastos?grupo=${group.id}`),
            },
            {
                name: "consultar gasto",
                route: "GET /gastos/:id",
                expected: 200,
                run: () => call("GET", `/api/v1/gastos/${expenseId}`, lector),
            },
            {
                name: "consultar gasto inexistente",
                route: "GET /gastos/:id",
                expected: 404,
                run: () => call("GET", `/api/v1/gastos/${goneExpense.id}`, ana),
            },
            {
                name: "consultar gasto de otro hogar",
                route: "GET /gastos/:id",
                expected: 403,
                run: async () => call("GET", `/api/v1/gastos/${expenseId}`, await app.actor()),
            },
            {
                name: "editar gasto",
                route: "PATCH /gastos/:id",
                expected: 200,
                run: () => call("PATCH", `/api/v1/gastos/${expenseId}`, ana, { description: "Cena" }),
            },
            {
                name: "editar gasto sin cambios",
                route: "PATCH /gastos/:id",
                expected: 400,
                run: () => call("PATCH", `/api/v1/gastos/${expenseId}`, ana, {}),
            },
            {
                name: "consultar balance",
                route: "GET /grupos/:id/balance",
                expected: 200,
                run: () => call("GET", `/api/v1/grupos/${group.id}/balance`, lector),
            },
            {
                name: "balance de hogar inexistente",
                route: "GET /grupos/:id/balance",
                expected: 404,
                run: () => call("GET", `/api/v1/grupos/${gone.id}/balance`, ana),
            },
            {
                name: "balance sin token",
                route: "GET /grupos/:id/balance",
                expected: 401,
                run: () => call("GET", `/api/v1/grupos/${group.id}/balance`),
            },
            {
                name: "saldar mas que la deuda",
                route: "POST /liquidaciones/saldar",
                expected: 409,
                run: () => call("POST", "/api/v1/liquidaciones/saldar", beto, saldarBody(101)),
            },
            {
                name: "saldar sin saldo",
                route: "POST /liquidaciones/saldar",
                expected: 409,
                run: () =>
                    call(
                        "POST",
                        "/api/v1/liquidaciones/saldar",
                        ana,
                        saldarBody(10, { fromUserId: ana.user.id, toUserId: beto.user.id }),
                    ),
            },
            {
                name: "saldar con el mismo usuario",
                route: "POST /liquidaciones/saldar",
                expected: 422,
                run: () =>
                    call("POST", "/api/v1/liquidaciones/saldar", beto, saldarBody(10, { toUserId: beto.user.id })),
            },
            {
                name: "saldar sin cuerpo valido",
                route: "POST /liquidaciones/saldar",
                expected: 400,
                run: () => call("POST", "/api/v1/liquidaciones/saldar", beto, {}),
            },
            {
                name: "saldar sin token",
                route: "POST /liquidaciones/saldar",
                expected: 401,
                run: () => call("POST", "/api/v1/liquidaciones/saldar", undefined, {}),
            },
            {
                name: "saldar como lector del hogar",
                route: "POST /liquidaciones/saldar",
                expected: 403,
                run: () => call("POST", "/api/v1/liquidaciones/saldar", lector, saldarBody(10)),
            },
            {
                name: "saldar parcialmente",
                route: "POST /liquidaciones/saldar",
                expected: 201,
                run: () => call("POST", "/api/v1/liquidaciones/saldar", beto, saldarBody(40)),
            },
        ];

        const observed = new Map<number, Set<string>>();
        for (const { name, route, expected, run } of cases) {
            const reply = await run();
            assert.equal(reply.status, expected, `${name} (${route})`);
            observed.set(reply.status, (observed.get(reply.status) ?? new Set()).add(route));
        }

        for (const code of REQUIRED) assert.ok(observed.has(code), `la matriz no observó ${String(code)}`);
        assert.ok(observed.get(409)?.has("POST /liquidaciones/saldar"));
        assert.ok(observed.get(422)?.has("POST /liquidaciones/saldar"));
        assert.ok(observed.get(404)?.has("GET /gastos/:id"));
        assert.ok(observed.get(404)?.has("GET /grupos/:id/balance"));
        assert.ok(observed.get(201)?.has("POST /liquidaciones/saldar"));

        const deleted = await call("DELETE", `/api/v1/gastos/${expenseId}`, ana);
        assert.equal(deleted.status, 204);
    });
});

void test("la matriz de códigos {200, 201, 400, 401, 403, 404, 405, 409, 422} se observa en repartir, balances y deudas", async () => {
    let exhaustRetries = false;
    await withEntities(
        async (app) => {
            const ana = await app.actor();
            const beto = await app.actor();
            const lector = await app.actor();
            const group = await app.seedGroup(ana.user, [
                [beto.user, GroupRole.MEMBER],
                [lector.user, GroupRole.READER],
            ]);
            const categoryId = await app.firstCategoryId();
            const gone = await app.seedGroup(ana.user);
            await app.repos.groupRepository.softDelete(gone.id, new Date());
            const body = (overrides: Record<string, unknown> = {}) => ({
                groupId: group.id,
                categoryId,
                description: "Cena",
                amountInCents: 100,
                splitType: "equal",
                participants: [{ userId: ana.user.id }, { userId: beto.user.id }],
                ...overrides,
            });
            const call = (method: string, path: string, who?: Actor, payload?: unknown) =>
                app.call(method, path, who, payload);
            const REPARTIR = "/api/v1/gastos/repartir";

            const cases: Case[] = [
                {
                    name: "repartir en partes iguales",
                    route: "POST /gastos/repartir",
                    expected: 201,
                    run: () => call("POST", REPARTIR, ana, body()),
                },
                {
                    name: "repartir sin cuerpo valido",
                    route: "POST /gastos/repartir",
                    expected: 400,
                    run: () => call("POST", REPARTIR, ana, {}),
                },
                {
                    name: "repartir sin token",
                    route: "POST /gastos/repartir",
                    expected: 401,
                    run: () => call("POST", REPARTIR, undefined, body()),
                },
                {
                    name: "repartir como lector del hogar",
                    route: "POST /gastos/repartir",
                    expected: 403,
                    run: () => call("POST", REPARTIR, lector, body()),
                },
                {
                    name: "repartir con porcentajes que no suman 100",
                    route: "POST /gastos/repartir",
                    expected: 422,
                    run: () =>
                        call(
                            "POST",
                            REPARTIR,
                            ana,
                            body({
                                splitType: "percentage",
                                participants: [{ userId: ana.user.id, basisPoints: 9000 }],
                            }),
                        ),
                },
                {
                    name: "repartir con otro metodo",
                    route: "GET /gastos/repartir",
                    expected: 405,
                    run: () => call("GET", REPARTIR, ana),
                },
                {
                    name: "repartir con los reintentos agotados",
                    route: "POST /gastos/repartir",
                    expected: 409,
                    run: async () => {
                        exhaustRetries = true;
                        try {
                            return await call("POST", REPARTIR, ana, body());
                        } finally {
                            exhaustRetries = false;
                        }
                    },
                },
            ];
            for (const suffix of ["balances", "deudas"]) {
                const route = `GET /grupos/:id/${suffix}`;
                cases.push(
                    {
                        name: `${suffix} del hogar`,
                        route,
                        expected: 200,
                        run: () => call("GET", `/api/v1/grupos/${group.id}/${suffix}`, lector),
                    },
                    {
                        name: `${suffix} sin token`,
                        route,
                        expected: 401,
                        run: () => call("GET", `/api/v1/grupos/${group.id}/${suffix}`),
                    },
                    {
                        name: `${suffix} de un hogar ajeno`,
                        route,
                        expected: 403,
                        run: async () => call("GET", `/api/v1/grupos/${group.id}/${suffix}`, await app.actor()),
                    },
                    {
                        name: `${suffix} de un hogar inexistente`,
                        route,
                        expected: 404,
                        run: () => call("GET", `/api/v1/grupos/${gone.id}/${suffix}`, ana),
                    },
                    {
                        name: `${suffix} con otro metodo`,
                        route,
                        expected: 405,
                        run: () => call("POST", `/api/v1/grupos/${group.id}/${suffix}`, ana, {}),
                    },
                );
            }

            const observed = new Map<number, Set<string>>();
            for (const { name, route, expected, run } of cases) {
                const reply = await run();
                assert.equal(reply.status, expected, `${name} (${route})`);
                observed.set(reply.status, (observed.get(reply.status) ?? new Set()).add(route));
            }
            for (const code of [200, 201, 400, 401, 403, 404, 405, 409, 422]) {
                assert.ok(observed.has(code), `la matriz no observó ${String(code)}`);
            }
            for (const code of [200, 401, 403, 404, 405]) {
                assert.ok(observed.get(code)?.has("GET /grupos/:id/balances"), `balances ${String(code)}`);
                assert.ok(observed.get(code)?.has("GET /grupos/:id/deudas"), `deudas ${String(code)}`);
            }
            for (const code of [201, 400, 401, 403, 409, 422]) {
                assert.ok(observed.get(code)?.has("POST /gastos/repartir"), `repartir ${String(code)}`);
            }
            assert.ok(observed.get(405)?.has("GET /gastos/repartir"));
        },
        (repos) => ({
            crossBalanceRepository: new Proxy(repos.crossBalanceRepository, {
                get(target, property) {
                    if (property === "applyDeltas" && exhaustRetries) {
                        return () => Promise.reject(new TransactionRetriesExhaustedError(3, "40001"));
                    }
                    const value: unknown = Reflect.get(target, property, target);
                    return typeof value === "function"
                        ? (value as (...args: unknown[]) => unknown).bind(target)
                        : value;
                },
            }),
        }),
    );
});

void test("la matriz de codigos de prestamos y abonos se observa por ruta", async () => {
    await withLoanWorld(async (world, app) => {
        const observed = new Map<number, Set<string>>();
        const seen = (route: string, status: number): number => {
            observed.set(status, (observed.get(status) ?? new Set<string>()).add(route));
            return status;
        };
        const id = String((await world.loan({ amountInCents: 1000 })).id);
        const ghost = randomUUID();
        const checks: [string, number, () => Promise<{ status: number }>][] = [
            ["POST /prestamos", 201, () => world.create(world.beto)],
            ["POST /prestamos", 400, () => world.create(world.beto, { amountInCents: 0 })],
            ["POST /prestamos", 401, () => app.call("POST", "/api/v1/prestamos", undefined, {})],
            ["POST /prestamos", 403, () => world.create(world.ajeno)],
            ["POST /prestamos", 422, () => world.create(world.beto, { borrowerId: world.beto.user.id })],
            ["GET /prestamos", 200, () => world.list(world.ana)],
            ["GET /prestamos", 400, () => app.call("GET", "/api/v1/prestamos", world.ana)],
            ["GET /prestamos", 403, () => world.list(world.ajeno)],
            ["GET /prestamos/:id", 200, () => world.get(world.carla, id)],
            ["GET /prestamos/:id", 403, () => world.get(world.ajeno, id)],
            ["GET /prestamos/:id", 403, () => world.get(world.admin, ghost)],
            ["POST /prestamos/:id/abonos", 201, () => world.pay(world.carla, id, 100)],
            ["POST /prestamos/:id/abonos", 403, () => world.pay(world.lector, id, 100)],
            ["POST /prestamos/:id/abonos", 409, () => world.pay(world.carla, id, 100_000)],
            ["GET /prestamos/:id/abonos", 200, () => world.payments(world.beto, id)],
            ["POST /prestamos/:id/liquidar", 200, () => world.liquidate(world.beto, id)],
            ["POST /prestamos/:id/liquidar", 409, () => world.liquidate(world.beto, id)],
            ["PUT /prestamos/:id", 405, () => app.call("PUT", `/api/v1/prestamos/${id}`, world.beto, {})],
            [
                "GET /prestamos/:id",
                404,
                async () => {
                    await app.repos.groupRepository.softDelete(world.group.id, new Date());
                    return world.get(world.carla, id);
                },
            ],
        ];
        for (const [route, expected, run] of checks) {
            assert.equal(seen(route, (await run()).status), expected, route);
        }
        for (const code of [200, 201, 400, 401, 403, 404, 405, 409, 422]) {
            assert.ok(observed.has(code), `la matriz no observo ${String(code)}`);
        }
    });
});

void test("la matriz de codigos de inversiones, aportes y rendimientos se observa por ruta", async () => {
    await withInvestmentWorld(async (world, app) => {
        const observed = new Map<number, Set<string>>();
        const seen = (route: string, status: number): number => {
            observed.set(status, (observed.get(status) ?? new Set<string>()).add(route));
            return status;
        };
        const id = String((await world.investment()).id);
        const ghost = randomUUID();
        const account = await world.account(world.beto, 1000);
        const checks: [string, number, () => Promise<{ status: number }>][] = [
            ["POST /inversiones", 201, () => world.create(world.ana)],
            ["POST /inversiones", 400, () => world.create(world.ana, { name: "" })],
            ["POST /inversiones", 401, () => app.call("POST", "/api/v1/inversiones", undefined, {})],
            ["POST /inversiones", 403, () => world.create(world.beto)],
            ["POST /inversiones", 403, () => world.create(world.admin, { groupId: ghost })],
            ["GET /inversiones", 200, () => world.list(world.ana)],
            ["GET /inversiones", 400, () => app.call("GET", "/api/v1/inversiones", world.ana)],
            ["GET /inversiones", 403, () => world.list(world.ajeno)],
            ["GET /inversiones/:id", 200, () => world.get(world.carla, id)],
            ["GET /inversiones/:id", 403, () => world.get(world.ajeno, id)],
            ["GET /inversiones/:id", 403, () => world.get(world.admin, ghost)],
            [
                "POST /inversiones/:id/aportes",
                201,
                () => world.contribute(world.beto, id, { accountId: account.id, amountInCents: 100 }),
            ],
            [
                "POST /inversiones/:id/aportes",
                400,
                () => world.contribute(world.beto, id, { accountId: account.id, amountInCents: 0 }),
            ],
            [
                "POST /inversiones/:id/aportes",
                403,
                () => world.contribute(world.lector, id, { accountId: account.id, amountInCents: 1 }),
            ],
            [
                "POST /inversiones/:id/aportes",
                403,
                () => world.contribute(world.admin, ghost, { accountId: account.id, amountInCents: 1 }),
            ],
            [
                "POST /inversiones/:id/aportes",
                409,
                () => world.contribute(world.beto, id, { accountId: account.id, amountInCents: 100_000 }),
            ],
            [
                "POST /inversiones/:id/aportes",
                422,
                () => world.contribute(world.beto, id, { accountId: ghost, amountInCents: 1 }),
            ],
            ["GET /inversiones/:id/aportes", 200, () => world.contributions(world.beto, id)],
            [
                "POST /inversiones/:id/rendimientos",
                201,
                () => world.registerReturn(world.ana, id, { amountInCents: -5 }),
            ],
            [
                "POST /inversiones/:id/rendimientos",
                400,
                () => world.registerReturn(world.ana, id, { amountInCents: 0 }),
            ],
            [
                "POST /inversiones/:id/rendimientos",
                403,
                () => world.registerReturn(world.beto, id, { amountInCents: 1 }),
            ],
            [
                "POST /inversiones/:id/rendimientos",
                403,
                () => world.registerReturn(world.admin, ghost, { amountInCents: 1 }),
            ],
            ["GET /inversiones/:id/rendimientos", 200, () => world.returns(world.beto, id)],
            ["PUT /inversiones/:id", 405, () => app.call("PUT", `/api/v1/inversiones/${id}`, world.ana, {})],
            [
                "DELETE /inversiones/:id/aportes",
                405,
                () => app.call("DELETE", `/api/v1/inversiones/${id}/aportes`, world.ana),
            ],
            [
                "GET /inversiones/:id",
                404,
                async () => {
                    await app.repos.groupRepository.softDelete(world.group.id, new Date());
                    return world.get(world.carla, id);
                },
            ],
            ["POST /inversiones", 422, () => world.create(world.ana)],
            [
                "POST /inversiones/:id/aportes",
                404,
                () => world.contribute(world.beto, id, { accountId: account.id, amountInCents: 1 }),
            ],
            [
                "POST /inversiones/:id/rendimientos",
                404,
                () => world.registerReturn(world.ana, id, { amountInCents: 1 }),
            ],
        ];
        for (const [route, expected, run] of checks) {
            assert.equal(seen(route, (await run()).status), expected, route);
        }
        for (const code of [200, 201, 400, 401, 403, 404, 405, 409, 422]) {
            assert.ok(observed.has(code), `la matriz no observo ${String(code)}`);
        }
    });
});

void test("la matriz de codigos de listas de compras e items se observa por ruta", async () => {
    await withShoppingListWorld(async (world, app) => {
        const observed = new Map<number, Set<string>>();
        const seen = (route: string, status: number): number => {
            observed.set(status, (observed.get(status) ?? new Set<string>()).add(route));
            return status;
        };
        const id = String((await world.shoppingList()).id);
        const item = String((await world.item(id)).id);
        const ghost = randomUUID();
        const checks: [string, number, () => Promise<{ status: number }>][] = [
            ["POST /listas-compras", 201, () => world.create(world.beto)],
            ["POST /listas-compras", 400, () => world.create(world.ana, { name: "" })],
            ["POST /listas-compras", 401, () => app.call("POST", "/api/v1/listas-compras", undefined, {})],
            ["POST /listas-compras", 403, () => world.create(world.lector)],
            ["POST /listas-compras", 403, () => world.create(world.admin, { groupId: ghost })],
            ["GET /listas-compras", 200, () => world.list(world.ana)],
            ["GET /listas-compras", 400, () => app.call("GET", "/api/v1/listas-compras", world.ana)],
            ["GET /listas-compras", 403, () => world.list(world.ajeno)],
            ["GET /listas-compras/:id", 200, () => world.get(world.carla, id)],
            ["GET /listas-compras/:id", 403, () => world.get(world.ajeno, id)],
            ["GET /listas-compras/:id", 403, () => world.get(world.admin, ghost)],
            ["POST /listas-compras/:id/items", 201, () => world.addItem(world.beto, id, { name: "Pan" })],
            ["POST /listas-compras/:id/items", 400, () => world.addItem(world.beto, id, { name: "" })],
            ["POST /listas-compras/:id/items", 403, () => world.addItem(world.lector, id, { name: "Pan" })],
            ["POST /listas-compras/:id/items", 403, () => world.addItem(world.admin, ghost, { name: "Pan" })],
            ["GET /listas-compras/:id/items", 200, () => world.items(world.beto, id)],
            [
                "POST /listas-compras/:id/items/:itemId/comprar",
                200,
                () => world.purchase(world.beto, id, item, { priceInCents: 100 }),
            ],
            [
                "POST /listas-compras/:id/items/:itemId/comprar",
                400,
                () => world.purchase(world.beto, id, item, { priceInCents: 0 }),
            ],
            [
                "POST /listas-compras/:id/items/:itemId/comprar",
                403,
                () => world.purchase(world.lector, id, item, { priceInCents: 1 }),
            ],
            [
                "POST /listas-compras/:id/items/:itemId/comprar",
                404,
                () => world.purchase(world.beto, id, ghost, { priceInCents: 1 }),
            ],
            [
                "POST /listas-compras/:id/items/:itemId/comprar",
                409,
                () => world.purchase(world.beto, id, item, { priceInCents: 1 }),
            ],
            ["PUT /listas-compras/:id", 405, () => app.call("PUT", `/api/v1/listas-compras/${id}`, world.ana, {})],
            [
                "DELETE /listas-compras/:id/items",
                405,
                () => app.call("DELETE", `/api/v1/listas-compras/${id}/items`, world.ana),
            ],
            [
                "GET /listas-compras/:id",
                404,
                async () => {
                    await app.repos.groupRepository.softDelete(world.group.id, new Date());
                    return world.get(world.carla, id);
                },
            ],
            ["POST /listas-compras", 422, () => world.create(world.ana)],
            ["POST /listas-compras/:id/items", 404, () => world.addItem(world.beto, id, { name: "Pan" })],
        ];
        for (const [route, expected, run] of checks) {
            assert.equal(seen(route, (await run()).status), expected, route);
        }
        for (const code of [200, 201, 400, 401, 403, 404, 405, 409, 422]) {
            assert.ok(observed.has(code), `la matriz no observo ${String(code)}`);
        }
    });
});

void test("la matriz de codigos de compras a plazos se observa por ruta", async () => {
    await withInstallmentWorld(async (world, app) => {
        const observed = new Map<number, Set<string>>();
        const seen = (route: string, status: number): number => {
            observed.set(status, (observed.get(status) ?? new Set<string>()).add(route));
            return status;
        };
        const card = await world.card();
        const id = String((await world.purchase(card.id)).id);
        const checks: [string, number, () => Promise<{ status: number }>][] = [
            ["POST /compras-plazos", 201, () => world.create(world.ana, card.id)],
            ["POST /compras-plazos", 400, () => world.create(world.ana, card.id, { totalInstallments: 0 })],
            ["POST /compras-plazos", 401, () => world.create(undefined, card.id)],
            ["POST /compras-plazos", 403, () => world.create(world.lector, card.id)],
            ["POST /compras-plazos", 422, () => world.create(world.beto, card.id)],
            ["GET /compras-plazos", 200, () => world.list(world.ana, card.id)],
            ["GET /compras-plazos", 400, () => app.call("GET", "/api/v1/compras-plazos?limit=0", world.ana)],
            ["GET /compras-plazos", 200, () => app.call("GET", "/api/v1/compras-plazos", world.ana)],
            ["GET /compras-plazos/resumen", 200, () => app.call("GET", "/api/v1/compras-plazos/resumen", world.ana)],
            [
                "GET /compras-plazos/resumen",
                400,
                () => app.call("GET", `/api/v1/compras-plazos/resumen?cuenta=${id}`, world.ana),
            ],
            ["GET /compras-plazos/resumen", 401, () => app.call("GET", "/api/v1/compras-plazos/resumen")],
            [
                "POST /compras-plazos/resumen",
                405,
                () => app.call("POST", "/api/v1/compras-plazos/resumen", world.ana, {}),
            ],
            ["GET /compras-plazos", 404, () => world.list(world.beto, card.id)],
            ["GET /compras-plazos/:id", 200, () => world.get(world.ana, id)],
            ["GET /compras-plazos/:id", 404, () => world.get(world.beto, id)],
            ["POST /compras-plazos/:id/adelantar", 200, () => world.advance(world.ana, id, { count: 1 })],
            ["POST /compras-plazos/:id/adelantar", 400, () => world.advance(world.ana, id, { count: 0 })],
            ["POST /compras-plazos/:id/adelantar", 409, () => world.advance(world.ana, id, { count: 99 })],
            ["POST /compras-plazos/:id/cancelar", 200, () => world.cancel(world.ana, id, {})],
            ["POST /compras-plazos/:id/cancelar", 409, () => world.cancel(world.ana, id, {})],
            ["PUT /compras-plazos/:id", 405, () => app.call("PUT", `/api/v1/compras-plazos/${id}`, world.ana, {})],
            ["DELETE /compras-plazos", 405, () => app.call("DELETE", "/api/v1/compras-plazos", world.ana)],
        ];
        for (const [route, expected, run] of checks) {
            assert.equal(seen(route, (await run()).status), expected, route);
        }
        for (const code of [200, 201, 400, 401, 403, 404, 405, 409, 422]) {
            assert.ok(observed.has(code), `la matriz no observo ${String(code)}`);
        }
    });
});

void test("la matriz de codigos del resumen de cuenta se observa por ruta", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const path = (id: string) => `/api/v1/cuentas/${id}/resumen`;
        const checks: [number, () => Promise<{ status: number }>][] = [
            [200, () => app.call("GET", path(card.id), world.ana)],
            [200, () => app.call("GET", path(card.id), world.ana)],
            [400, () => app.call("GET", `${path(card.id)}?x=1`, world.ana)],
            [401, () => app.call("GET", path(card.id))],
            [404, () => app.call("GET", path(card.id), world.beto)],
            [404, () => app.call("GET", path(randomUUID()), world.ana)],
            [405, () => app.call("POST", path(card.id), world.ana, {})],
        ];
        for (const [expected, run] of checks) assert.equal((await run()).status, expected);
    });
});

void test("la matriz de codigos de los pagos a tarjeta se observa por ruta", async () => {
    await withCardPaymentWorld(async (world, app) => {
        const card = await world.card(world.ana, 50_000);
        const debit = await world.debit(world.ana, 100_000);
        const path = (id: string) => `/api/v1/cuentas/${id}/pagos`;
        const body = (amountInCents: number) => ({ sourceAccountId: debit.id, amountInCents });
        const checks: [number, () => Promise<{ status: number }>][] = [
            [201, () => app.call("POST", path(card.id), world.ana, body(20_000))],
            [400, () => app.call("POST", path(card.id), world.ana, { sourceAccountId: debit.id })],
            [401, () => app.call("POST", path(card.id), undefined, body(1))],
            [403, () => app.call("POST", path(card.id), world.lector, body(1))],
            [404, () => app.call("POST", path(card.id), world.beto, body(1))],
            [404, () => app.call("POST", path(randomUUID()), world.ana, body(1))],
            [409, () => app.call("POST", path(card.id), world.ana, body(30_001))],
            [409, () => app.call("POST", path(debit.id), world.ana, body(1))],
            [405, () => app.call("DELETE", path(card.id), world.ana)],
            [200, () => app.call("GET", path(card.id), world.ana)],
            [400, () => app.call("GET", `${path(card.id)}?x=1`, world.ana)],
            [401, () => app.call("GET", path(card.id))],
            [404, () => app.call("GET", path(card.id), world.beto)],
            [409, () => app.call("GET", path(debit.id), world.ana)],
        ];
        for (const [expected, run] of checks) assert.equal((await run()).status, expected);
    });
});
