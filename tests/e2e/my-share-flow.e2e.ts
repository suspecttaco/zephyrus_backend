import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { OPENAPI_OPERATIONS } from "../../src/presentation/openapi/openapi.js";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";
import { joinByInvitation } from "../support/invitations.js";

const API = "/api/v1";
const UTILITIES = "c0000000-0000-4000-8000-000000000003";

let server: RealServer;

interface Person {
    id: string;
    token: string;
}

type Row = Record<string, unknown>;

const run = randomUUID().slice(0, 8);
const people: { ana?: Person; beto?: Person; carla?: Person; ajeno?: Person } = {};
const state: { group?: string; category?: string; list?: string; debt?: string } = {};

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

const call = (token: string | undefined, method: string, path: string, body?: unknown) =>
    contracted(server.base, method, path, token, body);

async function register(name: string): Promise<Person> {
    const email = `${name}-${run}@example.test`;
    const created = await call(undefined, "POST", `${API}/auth/register`, { email, password: PASSWORD, name });
    assert.equal(created.status, 201);
    const login = await call(undefined, "POST", `${API}/auth/login`, { email, password: PASSWORD });
    assert.equal(login.status, 200);
    return { id: (created.body.user as { id: string }).id, token: login.body.accessToken as string };
}

const share = (path = "") => `${API}/grupos/${known(state.group, "group")}/mi-parte${path}`;

async function expense(payer: Person, parts: [Person, number][], extra: Row = {}): Promise<void> {
    const reply = await call(payer.token, "POST", `${API}/gastos`, {
        groupId: known(state.group, "group"),
        categoryId: known(state.category, "category"),
        description: "Gasto",
        amountInCents: parts.reduce((sum, [, cents]) => sum + cents, 0),
        split: parts.map(([person, cents]) => ({ userId: person.id, amountInCents: cents })),
        ...extra,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
}

const summaryOf = async (person: Person): Promise<Row> => {
    const reply = await call(person.token, "GET", share());
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body.data as Row;
};

void test("E2E mi parte paso 1: el escenario de design.md se construye con gastos, lista, deuda N50 y prestamo", async () => {
    for (const name of ["ana", "beto", "carla", "ajeno"] as const) people[name] = await register(name);
    const [ana, beto, carla] = [who("ana"), who("beto"), who("carla")];
    const group = await call(ana.token, "POST", `${API}/grupohogares`, { name: `Casa ${run}` });
    assert.equal(group.status, 201);
    state.group = String(group.body.id);
    for (const member of [beto, carla]) {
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

    const list = await call(beto.token, "POST", `${API}/listas-compras`, { groupId: state.group, name: "Despensa" });
    assert.equal(list.status, 201);
    state.list = String(list.body.id);

    await expense(ana, [
        [ana, 3_000],
        [beto, 3_000],
        [carla, 3_000],
    ]);
    await expense(
        beto,
        [
            [ana, 1_500],
            [beto, 1_500],
            [carla, 1_500],
        ],
        { shoppingListId: state.list },
    );
    await expense(
        carla,
        [
            [ana, 1_000],
            [carla, 2_000],
        ],
        { categoryId: UTILITIES },
    );

    const debt = await call(ana.token, "POST", `${API}/deudas-hogar`, {
        groupId: state.group,
        debtorId: carla.id,
        concept: "Concepto N50",
        notes: "nota privada",
        amountInCents: 2_000,
        source: { type: "NEW_EXPENSE", categoryId: state.category, description: "Pago por otro", spentInCents: 2_000 },
    });
    assert.equal(debt.status, 201);
    state.debt = String(debt.body.id);
    const collected = await call(ana.token, "POST", `${API}/deudas-hogar/${state.debt}/cobros`, { amountInCents: 500 });
    assert.equal(collected.status, 201);

    const loan = await call(beto.token, "POST", `${API}/prestamos`, {
        groupId: state.group,
        lenderId: beto.id,
        borrowerId: ana.id,
        amountInCents: 1_000,
        description: "Prestamo",
    });
    assert.equal(loan.status, 201);
});

void test("E2E mi parte paso 2: el resumen da +4000, cuadra con /balances y reparte por origen", async () => {
    const [ana, beto, carla] = [who("ana"), who("beto"), who("carla")];
    const summary = await summaryOf(ana);
    assert.equal(summary.netInCents, 4_000);
    assert.equal(summary.reconciled, true);
    assert.deepEqual(summary.counterparties, [
        { userId: carla.id, netInCents: 3_500 },
        { userId: beto.id, netInCents: 500 },
    ]);
    const byOrigin = Object.fromEntries(
        (summary.byOrigin as { origin: string; netInCents: number }[]).map((entry) => [entry.origin, entry.netInCents]),
    );
    assert.deepEqual(byOrigin, {
        EXPENSE: 6_000,
        SHOPPING_LIST: -1_500,
        UTILITY: -1_000,
        HOUSEHOLD_DEBT: 2_000,
        LOAN: -1_000,
        PAYMENT: -500,
    });
    const balances = await call(ana.token, "GET", `${API}/grupos/${known(state.group, "group")}/balances`);
    const mine = (balances.body.data as { userId: string; netInCents: number }[]).find((row) => row.userId === ana.id);
    assert.equal(mine?.netInCents, 4_000);
    assert.equal((await summaryOf(beto)).reconciled, true);
});

void test("E2E mi parte paso 3: el detalle lista siete lineas, filtra y pagina de forma estable", async () => {
    const ana = who("ana");
    const all = await call(ana.token, "GET", share("/detalle"));
    assert.equal(all.status, 200);
    assert.equal(all.body.total, 7);
    const lines = all.body.data as Row[];
    const signed = lines.reduce(
        (sum, line) => sum + (line.direction === "owed_to_me" ? 1 : -1) * Number(line.amountInCents),
        0,
    );
    assert.equal(signed, 4_000);
    const listed = await call(ana.token, "GET", share("/detalle?origin=SHOPPING_LIST"));
    assert.equal(listed.body.total, 1);
    assert.equal((listed.body.data as Row[])[0].shoppingListId, state.list);
    const paged = await call(ana.token, "GET", share("/detalle?limit=3&page=2"));
    assert.deepEqual(
        (paged.body.data as Row[]).map((line) => line.refId),
        lines.slice(3, 6).map((line) => line.refId),
    );
});

void test("E2E mi parte paso 4: privacidad, ajeno, anonimo, consulta invalida y metodo no permitido", async () => {
    const [ana, beto, carla, ajeno] = [who("ana"), who("beto"), who("carla"), who("ajeno")];
    const betoLines = JSON.stringify((await call(beto.token, "GET", share("/detalle"))).body);
    assert.ok(!betoLines.includes("nota privada"));
    assert.ok(!betoLines.includes("Concepto N50"));
    const carlaDetail = (await call(carla.token, "GET", share("/detalle"))).body.data as Row[];
    assert.ok(carlaDetail.every((line) => line.counterpartyUserId !== beto.id || line.type !== "household_debt"));
    assert.equal((await call(ajeno.token, "GET", share())).status, 403);
    assert.equal((await call(undefined, "GET", share())).status, 401);
    assert.equal((await call(ana.token, "GET", `${share()}?x=1`)).status, 400);
    assert.equal((await call(ana.token, "GET", share("/detalle?origin=NOPE"))).status, 400);
    assert.equal((await call(ana.token, "POST", share(), {})).status, 405);
    assert.equal((await call(ana.token, "GET", `${API}/grupos/no-es-uuid/mi-parte`)).status, 403);
});

void test("E2E mi parte: las dos rutas estan documentadas", () => {
    const documented = OPENAPI_OPERATIONS.filter((operation) => operation.path.includes("/mi-parte"));
    assert.equal(documented.length, 2);
});
