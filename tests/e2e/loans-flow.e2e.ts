import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { OPENAPI_OPERATIONS } from "../../src/presentation/openapi/openapi.js";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";
import { joinByInvitation } from "../support/invitations.js";

const API = "/api/v1";
const LOAN = 10000;
const FIRST_PAYMENT = 3000;
const SETTLED = 2000;

let server: RealServer;

interface Person {
    id: string;
    token: string;
}

const run = randomUUID().slice(0, 8);
const people: { ana?: Person; beto?: Person; ajeno?: Person } = {};
const state: { groupId?: string; loanId?: string } = {};

function who(name: keyof typeof people): Person {
    const person = people[name];
    assert.ok(person, `${name} must be registered by an earlier step`);
    return person;
}

const group = (): string => {
    assert.ok(state.groupId, "the household must exist");
    return state.groupId;
};

const loan = (): string => {
    assert.ok(state.loanId, "the loan must exist");
    return state.loanId;
};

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

const debts = async (token: string): Promise<unknown> =>
    (await contracted(server.base, "GET", `${API}/grupos/${group()}/balance`, token)).body.data;

void test("E2E prestamos paso 1: el hogar con dos miembros y un ajeno", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    people.ajeno = await register("ajeno");
    const created = await contracted(server.base, "POST", `${API}/grupohogares`, who("ana").token, {
        name: `Casa ${run}`,
    });
    assert.equal(created.status, 201);
    state.groupId = String(created.body.id);
    await joinByInvitation(
        (path, body) => contracted(server.base, "POST", path, who("ana").token, body),
        (path, body) => contracted(server.base, "POST", path, who("beto").token, body),
        group(),
        "MEMBER",
        API,
    );
});

void test("E2E prestamos paso 2: el prestamo se registra y el balance muestra la deuda", async () => {
    const ana = who("ana");
    const beto = who("beto");
    const created = await contracted(server.base, "POST", `${API}/prestamos`, ana.token, {
        groupId: group(),
        lenderId: ana.id,
        borrowerId: beto.id,
        amountInCents: LOAN,
        description: "Prestamo e2e",
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.status, "ACTIVE");
    assert.equal(created.body.remainingInCents, LOAN);
    state.loanId = String(created.body.id);
    assert.deepEqual(await debts(beto.token), [{ debtorId: beto.id, creditorId: ana.id, amountInCents: LOAN }]);
    assert.equal((await contracted(server.base, "GET", `${API}/prestamos/${loan()}`, who("ajeno").token)).status, 403);
});

void test("E2E prestamos paso 3: un abono parcial baja el balance y un saldar parcial lo reduce de nuevo", async () => {
    const ana = who("ana");
    const beto = who("beto");
    const partial = await contracted(server.base, "POST", `${API}/prestamos/${loan()}/abonos`, beto.token, {
        amountInCents: FIRST_PAYMENT,
    });
    assert.equal(partial.status, 201);
    assert.equal(partial.body.remainingInCents, LOAN - FIRST_PAYMENT);
    assert.equal(partial.body.loanStatus, "ACTIVE");
    assert.deepEqual(await debts(ana.token), [
        { debtorId: beto.id, creditorId: ana.id, amountInCents: LOAN - FIRST_PAYMENT },
    ]);

    const settled = await contracted(server.base, "POST", `${API}/liquidaciones/saldar`, beto.token, {
        groupId: group(),
        fromUserId: beto.id,
        toUserId: ana.id,
        amountInCents: SETTLED,
    });
    assert.equal(settled.status, 201);
    assert.deepEqual(await debts(ana.token), [
        { debtorId: beto.id, creditorId: ana.id, amountInCents: LOAN - FIRST_PAYMENT - SETTLED },
    ]);
    const detail = await contracted(server.base, "GET", `${API}/prestamos/${loan()}`, ana.token);
    assert.equal(detail.body.remainingInCents, LOAN - FIRST_PAYMENT);
});

void test("E2E prestamos paso 4: liquidar paga el remanente, revierte el saldo y una segunda liquidacion es 409", async () => {
    const ana = who("ana");
    const beto = who("beto");
    const done = await contracted(server.base, "POST", `${API}/prestamos/${loan()}/liquidar`, ana.token, {});
    assert.equal(done.status, 200);
    assert.equal(done.body.status, "PAID");
    assert.equal(done.body.remainingInCents, 0);
    assert.equal(done.body.settledBy, ana.id);
    // El saldar previo ya redujo SETTLED de la deuda: liquidar revierte todo el remanente del prestamo y el par
    // queda a favor de beto por esa diferencia (limite documentado).
    assert.deepEqual(await debts(ana.token), [{ debtorId: ana.id, creditorId: beto.id, amountInCents: SETTLED }]);
    assert.equal(
        (await contracted(server.base, "POST", `${API}/prestamos/${loan()}/liquidar`, ana.token, {})).status,
        409,
    );
    assert.equal(
        (await contracted(server.base, "POST", `${API}/prestamos/${loan()}/abonos`, beto.token, { amountInCents: 1 }))
            .status,
        409,
    );
});

void test("E2E prestamos paso 5: el listado de abonos tiene el abono de beto y el de la liquidacion", async () => {
    const payments = await contracted(server.base, "GET", `${API}/prestamos/${loan()}/abonos`, who("beto").token);
    assert.equal(payments.status, 200);
    const rows = payments.body.data as { amountInCents: number; paidBy: string }[];
    assert.deepEqual(
        rows.map((row) => row.amountInCents).sort((a, b) => a - b),
        [FIRST_PAYMENT, LOAN - FIRST_PAYMENT],
    );
    const listed = await contracted(server.base, "GET", `${API}/prestamos?grupo=${group()}`, who("ana").token);
    assert.equal(listed.body.total, 1);
});

void test("E2E prestamos: cada paso corresponde a una operacion documentada", () => {
    const keys = new Set(OPENAPI_OPERATIONS.map((operation) => `${operation.method.toUpperCase()} ${operation.path}`));
    for (const key of [
        "POST /prestamos",
        "GET /prestamos",
        "GET /prestamos/{id}",
        "POST /prestamos/{id}/abonos",
        "GET /prestamos/{id}/abonos",
        "POST /prestamos/{id}/liquidar",
    ]) {
        assert.ok(keys.has(key), key);
    }
});
