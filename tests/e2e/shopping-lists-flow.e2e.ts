import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { OPENAPI_OPERATIONS } from "../../src/presentation/openapi/openapi.js";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";
import { joinByInvitation } from "../support/invitations.js";

const API = "/api/v1";

let server: RealServer;

interface Person {
    id: string;
    token: string;
}

const run = randomUUID().slice(0, 8);
const people: { ana?: Person; beto?: Person; lector?: Person; ajeno?: Person } = {};
const state: { groupId?: string; listId?: string; milkId?: string; breadId?: string } = {};

function who(name: keyof typeof people): Person {
    const person = people[name];
    assert.ok(person, `${name} must be registered by an earlier step`);
    return person;
}

function known(value: string | undefined, label: string): string {
    assert.ok(value, `${label} must exist`);
    return value;
}

before(async () => {
    await prepareDatabase();
    server = await startRealServer();
});

after(async () => {
    await server.stop();
    await dropQueueKeys(server.queuePrefix);
});

async function register(name: string): Promise<Person> {
    const email = `${name}-${run}@example.test`;
    const created = await contracted(server.base, "POST", `${API}/auth/register`, undefined, {
        email,
        password: PASSWORD,
        name,
    });
    assert.equal(created.status, 201);
    const login = await contracted(server.base, "POST", `${API}/auth/login`, undefined, { email, password: PASSWORD });
    assert.equal(login.status, 200);
    return { id: (created.body.user as { id: string }).id, token: String(login.body.accessToken) };
}

void test("E2E listas paso 1: el hogar con un administrador, un miembro, un lector y un ajeno", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    people.lector = await register("lector");
    people.ajeno = await register("ajeno");
    const created = await contracted(server.base, "POST", `${API}/grupohogares`, who("ana").token, {
        name: `Casa ${run}`,
    });
    assert.equal(created.status, 201);
    state.groupId = String(created.body.id);
    for (const [person, role] of [
        ["beto", "MEMBER"],
        ["lector", "READER"],
    ] as const) {
        await joinByInvitation(
            (path, body) => contracted(server.base, "POST", path, who("ana").token, body),
            (path, body) => contracted(server.base, "POST", path, who(person).token, body),
            state.groupId,
            role,
            API,
        );
    }
});

void test("E2E listas paso 2: el miembro crea la lista y el lector y el ajeno reciben 403", async () => {
    const body = { groupId: known(state.groupId, "group"), name: "Súper e2e" };
    assert.equal(
        (await contracted(server.base, "POST", `${API}/listas-compras`, who("lector").token, body)).status,
        403,
    );
    assert.equal(
        (await contracted(server.base, "POST", `${API}/listas-compras`, who("ajeno").token, body)).status,
        403,
    );
    const created = await contracted(server.base, "POST", `${API}/listas-compras`, who("beto").token, body);
    assert.equal(created.status, 201);
    assert.equal(created.body.status, "OPEN");
    assert.equal(created.body.itemCount, 0);
    state.listId = String(created.body.id);
});

void test("E2E listas paso 3: se agregan items con y sin cantidad y un cuerpo vacio da 400", async () => {
    const path = `${API}/listas-compras/${known(state.listId, "list")}/items`;
    const milk = await contracted(server.base, "POST", path, who("beto").token, {
        name: "Leche",
        quantity: 2,
        estimatedPriceInCents: 900,
    });
    assert.equal(milk.status, 201);
    assert.equal(milk.body.status, "PENDING");
    state.milkId = String(milk.body.id);
    const bread = await contracted(server.base, "POST", path, who("ana").token, { name: "Pan" });
    assert.equal(bread.status, 201);
    assert.equal(bread.body.quantity, 1);
    state.breadId = String(bread.body.id);
    assert.equal((await contracted(server.base, "POST", path, who("beto").token, {})).status, 400);
    assert.equal((await contracted(server.base, "POST", path, who("lector").token, { name: "Sal" })).status, 403);
});

void test("E2E listas paso 4: la compra registra precio y comprador y la segunda compra da 409", async () => {
    const path = (item?: string) =>
        `${API}/listas-compras/${known(state.listId, "list")}/items/${known(item, "item")}/comprar`;
    const bought = await contracted(server.base, "POST", path(state.milkId), who("beto").token, { priceInCents: 1800 });
    assert.equal(bought.status, 200);
    assert.equal(bought.body.status, "PURCHASED");
    assert.equal(bought.body.purchasedPriceInCents, 1800);
    assert.equal(bought.body.purchasedBy, who("beto").id);
    const again = await contracted(server.base, "POST", path(state.milkId), who("ana").token, { priceInCents: 1 });
    assert.equal(again.status, 409);
    const missing = await contracted(server.base, "POST", path(randomUUID()), who("ana").token, { priceInCents: 1 });
    assert.equal(missing.status, 404);
    assert.equal(
        (await contracted(server.base, "POST", path(state.breadId), who("lector").token, { priceInCents: 1 })).status,
        403,
    );
});

void test("E2E listas paso 5: el detalle y los listados muestran los agregados y respetan el hogar", async () => {
    const list = known(state.listId, "list");
    const token = who("lector").token;
    const detail = await contracted(server.base, "GET", `${API}/listas-compras/${list}`, token);
    assert.equal(detail.status, 200);
    assert.deepEqual([detail.body.itemCount, detail.body.purchasedCount, detail.body.spentInCents], [2, 1, 1800]);
    const items = await contracted(server.base, "GET", `${API}/listas-compras/${list}/items?comprado=true`, token);
    assert.equal(items.body.total, 1);
    const listed = await contracted(
        server.base,
        "GET",
        `${API}/listas-compras?grupo=${known(state.groupId, "group")}`,
        token,
    );
    assert.equal(listed.body.total, 1);
    assert.equal(
        (await contracted(server.base, "GET", `${API}/listas-compras/${list}`, who("ajeno").token)).status,
        403,
    );
});

void test("E2E listas: cada paso corresponde a una operacion documentada", () => {
    const keys = new Set(OPENAPI_OPERATIONS.map((operation) => `${operation.method.toUpperCase()} ${operation.path}`));
    for (const key of [
        "POST /listas-compras",
        "GET /listas-compras",
        "GET /listas-compras/{id}",
        "POST /listas-compras/{id}/items",
        "GET /listas-compras/{id}/items",
        "POST /listas-compras/{id}/items/{itemId}/comprar",
    ]) {
        assert.ok(keys.has(key), key);
    }
});
