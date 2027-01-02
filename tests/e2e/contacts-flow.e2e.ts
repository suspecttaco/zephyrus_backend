import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { OPENAPI_OPERATIONS } from "../../src/presentation/openapi/openapi.js";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";

const API = "/api/v1";
const CONTACTS = `${API}/contactos`;

let server: RealServer;

interface Person {
    id: string;
    token: string;
}

const run = randomUUID().slice(0, 8);
const people: { ana?: Person; beto?: Person } = {};
const state: { luis?: string; marta?: string } = {};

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

const call = (token: string | undefined, method: string, path: string, body?: unknown) =>
    contracted(server.base, method, path, token, body);

void test("E2E contactos paso 1: alta con y sin correo, duplicados y validacion", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    const token = who("ana").token;
    const luis = await call(token, "POST", CONTACTS, { name: "Luis Perez", email: "Luis@Example.com" });
    assert.equal(luis.status, 201);
    assert.equal(luis.body.email, "luis@example.com");
    state.luis = String(luis.body.id);
    const marta = await call(token, "POST", CONTACTS, { name: "Marta" });
    assert.equal(marta.status, 201);
    state.marta = String(marta.body.id);

    assert.equal((await call(token, "POST", CONTACTS, { name: "  luis   PEREZ" })).status, 409);
    assert.equal((await call(token, "POST", CONTACTS, { name: "Otro", email: "luis@example.com" })).status, 409);
    assert.equal((await call(token, "POST", CONTACTS, { name: "" })).status, 400);
    assert.equal((await call(undefined, "POST", CONTACTS, { name: "X" })).status, 401);
});

void test("E2E contactos paso 2: listado, busqueda, detalle y edicion", async () => {
    const token = who("ana").token;
    const listed = await call(token, "GET", CONTACTS);
    assert.equal(listed.status, 200);
    assert.deepEqual(
        (listed.body.data as Record<string, unknown>[]).map((row) => row.name),
        ["Luis Perez", "Marta"],
    );
    assert.equal((await call(token, "GET", `${CONTACTS}?buscar=example.com`)).body.total, 1);
    assert.equal((await call(token, "GET", `${CONTACTS}?buscar=${encodeURIComponent("LUÍS pérez")}`)).body.total, 1);
    assert.equal((await call(token, "GET", `${CONTACTS}?sortBy=createdAt&order=desc`)).status, 200);
    assert.equal((await call(token, "GET", `${CONTACTS}/${known(state.luis, "luis")}`)).status, 200);
    const patched = await call(token, "PATCH", `${CONTACTS}/${known(state.luis, "luis")}`, {
        name: "Luis P.",
        email: null,
    });
    assert.deepEqual([patched.status, patched.body.name, patched.body.email], [200, "Luis P.", null]);
});

void test("E2E contactos paso 3: archivar libera el nombre, restaurar respeta la unicidad y borrar es fisico", async () => {
    const token = who("ana").token;
    const luis = `${CONTACTS}/${known(state.luis, "luis")}`;
    assert.equal((await call(token, "POST", `${luis}/archivar`, {})).status, 200);
    assert.equal((await call(token, "POST", `${luis}/archivar`, {})).status, 409);
    assert.equal((await call(token, "GET", CONTACTS)).body.total, 1);
    assert.equal((await call(token, "GET", `${CONTACTS}?estado=ARCHIVED`)).body.total, 1);

    const twin = await call(token, "POST", CONTACTS, { name: "Luis P." });
    assert.equal(twin.status, 201);
    assert.equal((await call(token, "POST", `${luis}/restaurar`, {})).status, 409);
    assert.equal((await call(token, "DELETE", `${CONTACTS}/${String(twin.body.id)}`)).status, 204);
    assert.equal((await call(token, "POST", `${luis}/restaurar`, {})).status, 200);
    assert.equal((await call(token, "DELETE", luis)).status, 204);
    assert.equal((await call(token, "GET", luis)).status, 404);
});

void test("E2E contactos paso 4: el ajeno y el anonimo no ven ni tocan; el id mal formado es 404", async () => {
    const marta = `${CONTACTS}/${known(state.marta, "marta")}`;
    const beto = who("beto").token;
    assert.equal((await call(beto, "GET", marta)).status, 404);
    assert.equal((await call(beto, "PATCH", marta, { name: "Hack" })).status, 404);
    assert.equal((await call(beto, "POST", `${marta}/archivar`, {})).status, 404);
    assert.equal((await call(beto, "DELETE", marta)).status, 404);
    assert.equal((await call(beto, "GET", CONTACTS)).body.total, 0);
    assert.equal((await call(undefined, "GET", marta)).status, 401);
    assert.equal((await call(who("ana").token, "GET", `${CONTACTS}/no-es-uuid`)).status, 404);
    assert.equal((await call(who("ana").token, "GET", marta)).status, 200);
});

void test("E2E contactos: las siete rutas estan documentadas", () => {
    const documented = OPENAPI_OPERATIONS.filter(
        (operation) => operation.path.startsWith("/contactos") && operation.tag === "Contactos",
    ).map((operation) => `${operation.method} ${operation.path}`);
    assert.equal(documented.length, 7);
});
