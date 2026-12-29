import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { OPENAPI_OPERATIONS } from "../../src/presentation/openapi/openapi.js";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";
import { joinByInvitation } from "../support/invitations.js";

const API = "/api/v1";
const DEBTS = `${API}/deudas-hogar`;

let server: RealServer;

interface Person {
    id: string;
    token: string;
}

const run = randomUUID().slice(0, 8);
const people: { ana?: Person; beto?: Person; carla?: Person; ajeno?: Person } = {};
const state: { group?: string; category?: string; debt?: string; second?: string } = {};

const who = (name: keyof typeof people): Person => {
    const person = people[name];
    assert.ok(person, `${name} must be registered by an earlier step`);
    return person;
};

const known = (value: string | undefined, label: string): string => {
    assert.ok(value, `${label} must exist`);
    return value;
};

before(async () => {
    await prepareDatabase();
    server = await startRealServer();
});

after(async () => {
    await server.stop();
    await dropQueueKeys(server.queuePrefix);
});

const call = (
    token: string | undefined,
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
) => contracted(server.base, method, path, token, body, headers);

async function register(name: string): Promise<Person> {
    const email = `${name}-${run}@example.test`;
    const created = await call(undefined, "POST", `${API}/auth/register`, { email, password: PASSWORD, name });
    assert.equal(created.status, 201);
    const login = await call(undefined, "POST", `${API}/auth/login`, { email, password: PASSWORD });
    assert.equal(login.status, 200);
    return { id: (created.body.user as { id: string }).id, token: login.body.accessToken as string };
}

const newExpense = (debtorId: string, amountInCents: number) => ({
    groupId: known(state.group, "group"),
    debtorId,
    concept: "Super",
    amountInCents,
    source: {
        type: "NEW_EXPENSE",
        categoryId: known(state.category, "category"),
        description: "Super",
        spentInCents: 9_000,
    },
});

const household = async (token: string): Promise<Record<string, unknown>> =>
    (
        (await call(token, "GET", `${API}/reportes/balance?grupo=${known(state.group, "group")}`)).body.data as {
            household: Record<string, unknown>;
        }
    ).household;

void test("E2E deudas hogar paso 1: hogar, miembros y alta de dos deudas con idempotencia", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    people.carla = await register("carla");
    people.ajeno = await register("ajeno");
    const ana = who("ana");
    const group = await call(ana.token, "POST", `${API}/grupohogares`, { name: `Casa ${run}` });
    assert.equal(group.status, 201);
    state.group = String(group.body.id);
    for (const member of [who("beto"), who("carla")]) {
        await joinByInvitation(
            (path, body) => call(ana.token, "POST", path, body),
            (path, body) => call(member.token, "POST", path, body),
            state.group,
            "MEMBER",
            API,
        );
    }
    const categories = await call(ana.token, "GET", `${API}/categoriagastos`);
    state.category = (categories.body.data as { id: string }[])[0].id;

    const beto = who("beto");
    const headers = { "Idempotency-Key": `clave-${run}-1` };
    const created = await call(beto.token, "POST", DEBTS, newExpense(who("carla").id, 3_000), headers);
    assert.equal(created.status, 201);
    state.debt = String(created.body.id);
    assert.equal((await call(beto.token, "POST", DEBTS, newExpense(who("carla").id, 3_000), headers)).status, 200);
    assert.equal((await call(beto.token, "POST", DEBTS, newExpense(who("carla").id, 3_100), headers)).status, 409);
    const other = await call(beto.token, "POST", DEBTS, newExpense(who("ana").id, 1_000));
    assert.equal(other.status, 201);
    state.second = String(other.body.id);
    assert.equal((await household(ana.token)).openDebtsInCents, 4_000);
});

void test("E2E deudas hogar paso 2: disputa, resolucion, cobros parcial y total y anulacion", async () => {
    const [beto, carla] = [who("beto"), who("carla")];
    const debt = `${DEBTS}/${known(state.debt, "debt")}`;
    assert.equal((await call(carla.token, "POST", `${debt}/disputar`, { reason: "No fui yo" })).status, 200);
    assert.equal((await household(beto.token)).disputedDebtsInCents, 3_000);
    assert.equal((await call(beto.token, "POST", `${debt}/cobros`, { amountInCents: 100 })).status, 409);
    assert.equal((await call(beto.token, "POST", `${debt}/resolver-disputa`, { action: "KEEP" })).status, 200);
    assert.equal((await call(beto.token, "POST", `${debt}/cobros`, { amountInCents: 1_000 })).status, 201);
    const last = await call(beto.token, "POST", `${debt}/cobros`, { amountInCents: 2_000 });
    assert.equal(last.status, 201);
    assert.equal((last.body.debt as Record<string, unknown>).status, "SETTLED");
    assert.equal((await call(beto.token, "POST", `${debt}/cobros`, { amountInCents: 1 })).status, 409);
    assert.equal((await call(beto.token, "POST", `${DEBTS}/${known(state.second, "second")}/anular`, {})).status, 200);
    assert.equal((await household(who("ana").token)).openDebtsInCents, 0);
    const collections = await call(beto.token, "GET", `${debt}/cobros`);
    assert.equal(collections.body.total, 2);
});

void test("E2E deudas hogar paso 3: privacidad entre miembros, ajeno y anonimo", async () => {
    const debt = `${DEBTS}/${known(state.debt, "debt")}`;
    const ana = who("ana");
    assert.equal((await call(ana.token, "GET", debt)).status, 200);
    assert.equal((await call(who("ajeno").token, "GET", debt)).status, 403);
    assert.equal((await call(undefined, "GET", debt)).status, 401);
    assert.equal((await call(ana.token, "GET", `${DEBTS}/no-es-uuid`)).status, 404);
    const listed = await call(who("carla").token, "GET", `${DEBTS}?grupo=${known(state.group, "group")}`);
    assert.equal(listed.body.total, 1);
});

void test("E2E deudas hogar: las diez rutas estan documentadas", () => {
    const documented = OPENAPI_OPERATIONS.filter((operation) => operation.path.startsWith("/deudas-hogar"));
    assert.equal(documented.length, 10);
});
