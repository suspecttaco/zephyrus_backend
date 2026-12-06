import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ShoppingListStatus } from "../src/domain/enums.js";
import { errorCode, rows } from "./support/entities-support.js";
import type { Body, Reply } from "./support/entities-support.js";
import { SHOPPING_LISTS, withShoppingListWorld } from "./support/shopping-list-http.js";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const detailFields = (reply: Reply): string[] =>
    [...new Set(((reply.body.error as Body).details as { field: string }[]).map((detail) => detail.field))].sort();

void test("R1: el 201 de alta trae la forma exacta, no-store y la lista existe en detalle y listado", async () => {
    await withShoppingListWorld(async (world) => {
        const reply = await world.create(world.beto, { name: "  Super  " });
        assert.equal(reply.status, 201);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), [
            "createdAt",
            "createdBy",
            "groupId",
            "id",
            "itemCount",
            "name",
            "purchasedCount",
            "spentInCents",
            "status",
            "updatedAt",
        ]);
        assert.equal(reply.body.name, "Super");
        assert.equal(reply.body.status, "OPEN");
        assert.equal(reply.body.createdBy, world.beto.user.id);
        assert.equal(reply.body.groupId, world.group.id);
        assert.deepEqual([reply.body.itemCount, reply.body.purchasedCount, reply.body.spentInCents], [0, 0, 0]);
        assert.match(String(reply.body.createdAt), ISO);

        const id = String(reply.body.id);
        const detail = await world.get(world.carla, id);
        assert.equal(detail.status, 200);
        assert.deepEqual(detail.body, reply.body);
        assert.deepEqual(
            rows((await world.list(world.carla)).body).map((row) => row.id),
            [id],
        );
    });
});

void test("R1: no existen alias en ingles: /api/v1/shopping-lists responde 404", async () => {
    await withShoppingListWorld(async (world, app) => {
        const created = await world.shoppingList();
        const id = String(created.id);
        for (const path of [
            "/api/v1/shopping-lists",
            `/api/v1/shopping-lists/${id}`,
            `/api/v1/shopping-lists/${id}/items`,
            `/api/v1/shopping-lists/${id}/items/${randomUUID()}/comprar`,
        ]) {
            assert.equal((await app.call("GET", path, world.ana)).status, 404, path);
            assert.equal((await app.call("POST", path, world.ana, {})).status, 404, path);
        }
    });
});

void test("R3: {} autenticado responde 400 con groupId y name y sin 5xx", async () => {
    await withShoppingListWorld(async (world, app) => {
        const reply = await app.call("POST", SHOPPING_LISTS, world.beto, {});
        assert.equal(reply.status, 400);
        assert.equal(errorCode(reply), "invalid_request");
        assert.deepEqual(detailFields(reply), ["groupId", "name"]);
    });
});

void test("R3: en listas, cada tipo de error del alta nombra su campo y no escribe nada", async () => {
    await withShoppingListWorld(async (world) => {
        const cases: [Body, string][] = [
            [{ name: "" }, "name"],
            [{ name: "   " }, "name"],
            [{ name: "x".repeat(121) }, "name"],
            [{ name: 5 }, "name"],
            [{ groupId: "x" }, "groupId"],
            [{ extra: 1 }, "extra"],
        ];
        for (const [change, field] of cases) {
            const reply = await world.create(world.ana, change);
            assert.equal(reply.status, 400, JSON.stringify(change));
            assert.deepEqual(detailFields(reply), [field]);
        }
        assert.equal(rows((await world.list(world.ana)).body).length, 0);
    });
});

void test("R2: 401 sin token, 403 al lector global, al lector del hogar y al ajeno; el miembro no administrador crea", async () => {
    await withShoppingListWorld(async (world) => {
        assert.equal((await world.create(undefined)).status, 401);
        assert.equal((await world.create(world.lectorGlobal, {})).status, 403);
        for (const who of [world.lector, world.ajeno]) {
            assert.equal((await world.create(who)).status, 403);
        }
        assert.equal((await world.create(world.ajeno, { groupId: randomUUID() })).status, 403);
        assert.equal((await world.create(world.lector, { groupId: randomUUID() })).status, 403);
        assert.equal(rows((await world.list(world.ana)).body).length, 0);
        for (const who of [world.ana, world.beto, world.carla]) {
            assert.equal((await world.create(who)).status, 201);
        }
    });
});

void test("R2: el administrador global crea; el hogar inexistente es 422 para el global", async () => {
    await withShoppingListWorld(async (world) => {
        const global = await world.create(world.admin);
        assert.equal(global.status, 201);
        assert.equal(global.body.createdBy, world.admin.user.id);
        const missing = await world.create(world.admin, { groupId: randomUUID() });
        assert.equal(missing.status, 422);
        assert.equal(errorCode(missing), "unprocessable_entity");
    });
});

void test("R5: el 201 de item trae la forma exacta, valores por defecto y aparece en listado y conteo", async () => {
    await withShoppingListWorld(async (world) => {
        const id = String((await world.shoppingList()).id);
        const reply = await world.addItem(world.beto, id, { name: "  Leche  " });
        assert.equal(reply.status, 201);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), [
            "addedBy",
            "createdAt",
            "estimatedPriceInCents",
            "groupId",
            "id",
            "listId",
            "name",
            "purchasedAt",
            "purchasedBy",
            "purchasedPriceInCents",
            "quantity",
            "status",
            "updatedAt",
        ]);
        assert.equal(reply.body.name, "Leche");
        assert.equal(reply.body.quantity, 1);
        assert.equal(reply.body.estimatedPriceInCents, null);
        assert.equal(reply.body.status, "PENDING");
        assert.equal(reply.body.addedBy, world.beto.user.id);
        assert.equal(reply.body.listId, id);
        assert.equal(reply.body.groupId, world.group.id);
        assert.deepEqual(
            [reply.body.purchasedBy, reply.body.purchasedPriceInCents, reply.body.purchasedAt],
            [null, null, null],
        );

        const explicit = await world.addItem(world.ana, id, { name: "Pan", quantity: 3, estimatedPriceInCents: 1250 });
        assert.equal(explicit.body.quantity, 3);
        assert.equal(explicit.body.estimatedPriceInCents, 1250);
        const nulled = await world.addItem(world.ana, id, { name: "Sal", estimatedPriceInCents: null });
        assert.equal(nulled.body.estimatedPriceInCents, null);

        const listing = await world.items(world.carla, id);
        assert.equal(listing.status, 200);
        assert.deepEqual(
            rows(listing.body).map((row) => row.id),
            [reply.body.id, explicit.body.id, nulled.body.id],
        );
        assert.equal((await world.get(world.carla, id)).body.itemCount, 3);
    });
});

void test("R6: item invalido es 400 por campo y no escribe nada", async () => {
    await withShoppingListWorld(async (world) => {
        const id = String((await world.shoppingList()).id);
        const cases: [Body, string][] = [
            [{}, "name"],
            [{ name: "" }, "name"],
            [{ name: "x".repeat(121) }, "name"],
            [{ name: "a", quantity: 0 }, "quantity"],
            [{ name: "a", quantity: -2 }, "quantity"],
            [{ name: "a", quantity: 1.5 }, "quantity"],
            [{ name: "a", quantity: 10000 }, "quantity"],
            [{ name: "a", quantity: "2" }, "quantity"],
            [{ name: "a", estimatedPriceInCents: 0 }, "estimatedPriceInCents"],
            [{ name: "a", estimatedPriceInCents: -1 }, "estimatedPriceInCents"],
            [{ name: "a", estimatedPriceInCents: 1.5 }, "estimatedPriceInCents"],
            [{ name: "a", estimatedPriceInCents: "5" }, "estimatedPriceInCents"],
            [{ name: "a", extra: 1 }, "extra"],
        ];
        for (const [body, field] of cases) {
            const reply = await world.addItem(world.ana, id, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.deepEqual(detailFields(reply), [field]);
        }
        assert.equal(rows((await world.items(world.ana, id)).body).length, 0);
    });
});

void test("R6: una lista cerrada o cancelada rechaza items y compras con 409 sin escribir", async () => {
    await withShoppingListWorld(async (world, app) => {
        const id = String((await world.shoppingList()).id);
        const item = await world.item(id);
        const stored = await app.repos.shoppingListRepository.findById(id);
        assert.ok(stored);
        stored.close();
        await app.repos.shoppingListRepository.save(stored);
        const add = await world.addItem(world.ana, id, { name: "Otro" });
        assert.equal(add.status, 409);
        assert.equal(errorCode(add), "conflict");
        const buy = await world.purchase(world.ana, id, String(item.id), { priceInCents: 100 });
        assert.equal(buy.status, 409);
        assert.equal(errorCode(buy), "conflict");
        const detail = await world.get(world.ana, id);
        assert.deepEqual(
            [detail.body.status, detail.body.itemCount, detail.body.purchasedCount],
            [ShoppingListStatus.PURCHASED, 1, 0],
        );
    });
});

void test("R7: item 401 sin token y 403 al lector global, al lector, al ajeno y a un id inexistente; 404 al global con id fantasma", async () => {
    await withShoppingListWorld(async (world) => {
        const id = String((await world.shoppingList()).id);
        assert.equal((await world.addItem(undefined, id, { name: "a" })).status, 401);
        assert.equal((await world.addItem(world.lectorGlobal, id, {})).status, 403);
        assert.equal((await world.addItem(world.lector, id, { name: "a" })).status, 403);
        assert.equal((await world.addItem(world.ajeno, id, { name: "a" })).status, 403);
        for (const fake of [randomUUID(), "no-es-uuid"]) {
            assert.equal((await world.addItem(world.beto, fake, { name: "a" })).status, 403);
            assert.equal((await world.addItem(world.admin, fake, { name: "a" })).status, 404);
            assert.equal((await world.get(world.beto, fake)).status, 403);
            assert.equal((await world.get(world.admin, fake)).status, 404);
            assert.equal((await world.items(world.beto, fake)).status, 403);
            assert.equal((await world.items(world.admin, fake)).status, 404);
        }
        assert.equal(rows((await world.items(world.ana, id)).body).length, 0);
        assert.equal((await world.get(undefined, id)).status, 401);
        assert.equal((await world.items(undefined, id)).status, 401);
        assert.equal((await world.get(world.ajeno, id)).status, 403);
        for (const who of [world.lector, world.admin, world.beto]) {
            assert.equal((await world.get(who, id)).status, 200);
            assert.equal((await world.items(who, id)).status, 200);
        }
    });
});

void test("R8: la compra devuelve 200 con la forma exacta, actualiza agregados y no toca cuentas ni balances", async () => {
    await withShoppingListWorld(async (world, app) => {
        const id = String((await world.shoppingList()).id);
        const milk = await world.item(id, { name: "Leche", estimatedPriceInCents: 1000 });
        await world.item(id, { name: "Pan" });
        const balanceBefore = (await app.call("GET", `/api/v1/grupos/${world.group.id}/balance`, world.ana)).body;
        const reply = await world.purchase(world.beto, id, String(milk.id), { priceInCents: 2599 });
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), Object.keys(milk).sort());
        assert.equal(reply.body.status, "PURCHASED");
        assert.equal(reply.body.purchasedBy, world.beto.user.id);
        assert.equal(reply.body.purchasedPriceInCents, 2599);
        assert.match(String(reply.body.purchasedAt), ISO);
        assert.equal(reply.body.estimatedPriceInCents, 1000);
        assert.equal(reply.body.name, "Leche");

        const detail = await world.get(world.carla, id);
        assert.deepEqual([detail.body.itemCount, detail.body.purchasedCount, detail.body.spentInCents], [2, 1, 2599]);
        const bought = await world.items(world.carla, id, "comprado=true");
        assert.deepEqual(
            rows(bought.body).map((row) => row.id),
            [milk.id],
        );
        assert.deepEqual(
            (await app.call("GET", `/api/v1/grupos/${world.group.id}/balance`, world.ana)).body,
            balanceBefore,
        );
    });
});

void test("R9: la segunda compra es 409, no sobrescribe y un item ajeno a la lista o inexistente es 404", async () => {
    await withShoppingListWorld(async (world) => {
        const id = String((await world.shoppingList()).id);
        const other = String((await world.shoppingList({ name: "Otra" })).id);
        const item = await world.item(id);
        const foreign = await world.item(other, { name: "Ajeno" });
        assert.equal((await world.purchase(world.beto, id, String(item.id), { priceInCents: 100 })).status, 200);
        const second = await world.purchase(world.carla, id, String(item.id), { priceInCents: 999 });
        assert.equal(second.status, 409);
        assert.equal(errorCode(second), "conflict");
        const [stored] = rows((await world.items(world.ana, id)).body);
        assert.equal(stored.purchasedPriceInCents, 100);
        assert.equal(stored.purchasedBy, world.beto.user.id);
        for (const itemId of [String(foreign.id), randomUUID(), "no-es-uuid"]) {
            const reply = await world.purchase(world.beto, id, itemId, { priceInCents: 1 });
            assert.equal(reply.status, 404, itemId);
            assert.equal(errorCode(reply), "not_found");
        }
        assert.equal(rows((await world.items(world.ana, other, "comprado=true")).body).length, 0);
    });
});

void test("R9: precio ausente, cero, negativo, decimal, cadena o campo extra es 400", async () => {
    await withShoppingListWorld(async (world) => {
        const id = String((await world.shoppingList()).id);
        const item = String((await world.item(id)).id);
        const cases: [Body, string][] = [
            [{}, "priceInCents"],
            [{ priceInCents: 0 }, "priceInCents"],
            [{ priceInCents: -5 }, "priceInCents"],
            [{ priceInCents: 1.5 }, "priceInCents"],
            [{ priceInCents: "10" }, "priceInCents"],
            [{ priceInCents: 1, extra: 1 }, "extra"],
        ];
        for (const [body, field] of cases) {
            const reply = await world.purchase(world.beto, id, item, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.deepEqual(detailFields(reply), [field]);
        }
        assert.equal((await world.get(world.beto, id)).body.purchasedCount, 0);
    });
});

void test("R9: compra 401 sin token; 403 al lector global, al lector, al ajeno y a la lista fantasma; 404 al global; el 403 precede al 404 del item", async () => {
    await withShoppingListWorld(async (world) => {
        const id = String((await world.shoppingList()).id);
        const item = String((await world.item(id)).id);
        const body = { priceInCents: 1 };
        assert.equal((await world.purchase(undefined, id, item, body)).status, 401);
        assert.equal((await world.purchase(world.lectorGlobal, id, item, body)).status, 403);
        for (const who of [world.lector, world.ajeno]) {
            assert.equal((await world.purchase(who, id, item, body)).status, 403);
            assert.equal((await world.purchase(who, id, randomUUID(), body)).status, 403);
        }
        for (const fake of [randomUUID(), "no-es-uuid"]) {
            assert.equal((await world.purchase(world.beto, fake, item, body)).status, 403);
            assert.equal((await world.purchase(world.admin, fake, item, body)).status, 404);
        }
        assert.equal((await world.get(world.ana, id)).body.purchasedCount, 0);
        assert.equal((await world.purchase(world.admin, id, item, body)).status, 200);
    });
});

void test("R11: listado de listas por estado, orden y paginacion; hogar ajeno 403, grupo ausente 400, hogar inexistente 403/404", async () => {
    await withShoppingListWorld(async (world, app) => {
        const first = await world.shoppingList({ name: "b" });
        await world.shoppingList({ name: "a" });
        await world.shoppingList({ name: "c" });
        const stored = await app.repos.shoppingListRepository.findById(String(first.id));
        assert.ok(stored);
        stored.cancel();
        await app.repos.shoppingListRepository.save(stored);

        const names = async (query: string) => rows((await world.list(world.beto, query)).body).map((row) => row.name);
        assert.deepEqual(await names("sortBy=name&order=asc"), ["a", "b", "c"]);
        assert.deepEqual(await names("estado=CANCELLED"), ["b"]);
        assert.deepEqual(await names("estado=OPEN&sortBy=name&order=desc"), ["c", "a"]);
        assert.deepEqual(await names(""), ["c", "a", "b"]);
        const page = await world.list(world.beto, "sortBy=name&order=asc&page=2&limit=2");
        assert.deepEqual([page.body.page, page.body.limit, page.body.total], [2, 2, 3]);
        assert.deepEqual(
            rows(page.body).map((row) => row.name),
            ["c"],
        );
        assert.equal((await world.list(world.ajeno)).status, 403);
        assert.equal((await world.list(world.lector)).status, 200);
        assert.equal((await world.list(world.admin)).status, 200);
        assert.equal((await world.list(world.beto, "estado=ACTIVE")).status, 400);
        assert.equal((await world.list(world.beto, "sortBy=quantity")).status, 400);
        assert.equal((await world.list(world.beto, "otro=1")).status, 400);
        assert.equal((await app.call("GET", SHOPPING_LISTS, world.beto)).status, 400);
        const missing = `${SHOPPING_LISTS}?grupo=${randomUUID()}`;
        assert.equal((await app.call("GET", missing, world.beto)).status, 403);
        assert.equal((await app.call("GET", missing, world.admin)).status, 404);
    });
});

void test("R11: el listado de items filtra por comprado, ordena por purchasedAt y pagina; los agregados son exactos", async () => {
    await withShoppingListWorld(async (world) => {
        const id = String((await world.shoppingList()).id);
        const a = await world.item(id, { name: "a" });
        const b = await world.item(id, { name: "b" });
        const c = await world.item(id, { name: "c" });
        await world.purchase(world.ana, id, String(c.id), { priceInCents: 300 });
        await world.purchase(world.ana, id, String(a.id), { priceInCents: 700 });

        const ids = async (query: string) => rows((await world.items(world.beto, id, query)).body).map((row) => row.id);
        assert.deepEqual(await ids(""), [a.id, b.id, c.id]);
        assert.deepEqual(await ids("order=desc"), [c.id, b.id, a.id]);
        assert.deepEqual(await ids("comprado=false"), [b.id]);
        assert.deepEqual(await ids("comprado=true&sortBy=purchasedAt&order=asc"), [c.id, a.id]);
        assert.deepEqual(await ids("sortBy=name&order=desc"), [c.id, b.id, a.id]);
        const page = await world.items(world.beto, id, "page=2&limit=2");
        assert.deepEqual([page.body.page, page.body.limit, page.body.total], [2, 2, 3]);
        assert.deepEqual(
            rows(page.body).map((row) => row.id),
            [c.id],
        );
        const detail = (await world.get(world.beto, id)).body;
        assert.deepEqual([detail.itemCount, detail.purchasedCount, detail.spentInCents], [3, 2, 1000]);
        const listed = rows((await world.list(world.beto)).body)[0];
        assert.deepEqual([listed.itemCount, listed.purchasedCount, listed.spentInCents], [3, 2, 1000]);
        for (const query of ["comprado=si", "sortBy=quantity", "grupo=1", "page=0", "limit=100000", "otro=1"]) {
            assert.equal((await world.items(world.beto, id, query)).status, 400, query);
        }
    });
});

void test("R11: listas e items de un hogar o lista no aparecen en otros", async () => {
    await withShoppingListWorld(async (world, app) => {
        const other = await app.seedGroup(world.ana.user);
        const mine = await world.shoppingList({ name: "mia" });
        const theirs = await world.shoppingList({ groupId: other.id, name: "otra" });
        await world.item(String(mine.id), { name: "mio" });
        await world.item(String(theirs.id), { name: "suyo" });
        assert.deepEqual(
            rows((await world.list(world.ana)).body).map((row) => row.id),
            [mine.id],
        );
        assert.deepEqual(
            rows((await world.items(world.ana, String(mine.id))).body).map((row) => row.name),
            ["mio"],
        );
        assert.equal((await world.get(world.beto, String(theirs.id))).status, 403);
        assert.equal((await world.items(world.beto, String(theirs.id))).status, 403);
        assert.equal((await world.get(world.ajeno, String(mine.id))).status, 403);
        assert.equal((await world.get(world.ana, String(mine.id))).body.itemCount, 1);
    });
});

void test("R15: otros metodos responden 405 con Allow y no existe PUT, PATCH ni DELETE", async () => {
    await withShoppingListWorld(async (world, app) => {
        const id = String((await world.shoppingList()).id);
        const item = String((await world.item(id)).id);
        const buy = `${SHOPPING_LISTS}/${id}/items/${item}/comprar`;
        const table: [string, string, string][] = [
            [SHOPPING_LISTS, "GET, HEAD, POST", "PUT"],
            [SHOPPING_LISTS, "GET, HEAD, POST", "DELETE"],
            [`${SHOPPING_LISTS}/${id}`, "GET, HEAD", "POST"],
            [`${SHOPPING_LISTS}/${id}`, "GET, HEAD", "PUT"],
            [`${SHOPPING_LISTS}/${id}`, "GET, HEAD", "PATCH"],
            [`${SHOPPING_LISTS}/${id}`, "GET, HEAD", "DELETE"],
            [`${SHOPPING_LISTS}/${id}/items`, "GET, HEAD, POST", "PUT"],
            [`${SHOPPING_LISTS}/${id}/items`, "GET, HEAD, POST", "PATCH"],
            [`${SHOPPING_LISTS}/${id}/items`, "GET, HEAD, POST", "DELETE"],
            [buy, "POST", "GET"],
            [buy, "POST", "PUT"],
            [buy, "POST", "PATCH"],
            [buy, "POST", "DELETE"],
        ];
        for (const [path, allow, method] of table) {
            const reply = await app.call(method, path, world.ana, method === "GET" ? undefined : {});
            assert.equal(reply.status, 405, `${method} ${path}`);
            assert.equal(reply.headers.get("allow"), allow, `${method} ${path}`);
            assert.equal(errorCode(reply), "method_not_allowed");
        }
    });
});

void test("R14: todas las respuestas llevan Cache-Control: no-store", async () => {
    await withShoppingListWorld(async (world) => {
        const id = String((await world.shoppingList()).id);
        const item = String((await world.item(id)).id);
        const replies = [
            await world.get(world.beto, id),
            await world.list(world.beto),
            await world.addItem(world.beto, id, { name: "x" }),
            await world.items(world.beto, id),
            await world.purchase(world.beto, id, item, { priceInCents: 1 }),
        ];
        for (const reply of replies) assert.equal(reply.headers.get("cache-control"), "no-store");
    });
});

void test("R15: un cuerpo grande es 413 y una codificacion desconocida es 415", async () => {
    await withShoppingListWorld(
        async (world, app) => {
            const big = await app.send("POST", SHOPPING_LISTS, {
                token: world.ana.token,
                rawBody: JSON.stringify({ ...world.listBody(), name: "x".repeat(5000) }),
            });
            assert.equal(big.status, 413);
            const text = await fetch(`${app.baseURL}${SHOPPING_LISTS}`, {
                method: "POST",
                headers: {
                    authorization: `Bearer ${world.ana.token}`,
                    "content-type": "application/json",
                    "content-encoding": "x-unknown",
                },
                body: JSON.stringify(world.listBody()),
            });
            assert.equal(text.status, 415);
        },
        { bodyLimitBytes: 1024 },
    );
});
