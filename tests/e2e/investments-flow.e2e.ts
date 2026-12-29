import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { OPENAPI_OPERATIONS } from "../../src/presentation/openapi/openapi.js";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";
import { joinByInvitation } from "../support/invitations.js";

const API = "/api/v1";
const OPENING = 5000;
const CONTRIBUTION = 1200;

let server: RealServer;

interface Person {
    id: string;
    token: string;
}

const run = randomUUID().slice(0, 8);
const people: { ana?: Person; beto?: Person; ajeno?: Person } = {};
const state: { groupId?: string; investmentId?: string; accountId?: string } = {};

function who(name: keyof typeof people): Person {
    const person = people[name];
    assert.ok(person, `${name} must be registered by an earlier step`);
    return person;
}

const group = (): string => {
    assert.ok(state.groupId, "the household must exist");
    return state.groupId;
};

const investment = (): string => {
    assert.ok(state.investmentId, "the investment must exist");
    return state.investmentId;
};

const account = (): string => {
    assert.ok(state.accountId, "the account must exist");
    return state.accountId;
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

const balance = async (): Promise<unknown> =>
    (await contracted(server.base, "GET", `${API}/cuentas/${account()}`, who("beto").token)).body.balanceInCents;

void test("E2E inversiones paso 1: el hogar con un administrador, un miembro y un ajeno", async () => {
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
    const opened = await contracted(server.base, "POST", `${API}/cuentas`, who("beto").token, {
        name: "Cartera",
        type: "CASH",
    });
    assert.equal(opened.status, 201);
    state.accountId = String(opened.body.id);
    const income = await contracted(server.base, "POST", `${API}/cuentas/${account()}/movimientos`, who("beto").token, {
        type: "INCOME",
        amountInCents: OPENING,
        description: "Saldo inicial",
    });
    assert.equal(income.status, 201);
});

void test("E2E inversiones paso 2: solo el administrador crea y el miembro y el ajeno reciben 403", async () => {
    const body = { groupId: group(), name: "Fondo e2e", expectedReturn: 5 };
    const denied = await contracted(server.base, "POST", `${API}/inversiones`, who("beto").token, body);
    assert.equal(denied.status, 403);
    assert.equal((await contracted(server.base, "POST", `${API}/inversiones`, who("ajeno").token, body)).status, 403);
    const created = await contracted(server.base, "POST", `${API}/inversiones`, who("ana").token, body);
    assert.equal(created.status, 201);
    assert.equal(created.body.status, "ACTIVE");
    assert.equal(created.body.investedInCents, 0);
    state.investmentId = String(created.body.id);
});

void test("E2E inversiones paso 3: el aporte descuenta la cuenta propia y no expone la cuenta", async () => {
    const path = `${API}/inversiones/${investment()}/aportes`;
    const done = await contracted(server.base, "POST", path, who("beto").token, {
        accountId: account(),
        amountInCents: CONTRIBUTION,
    });
    assert.equal(done.status, 201);
    assert.equal(done.body.investedInCents, CONTRIBUTION);
    assert.equal("accountId" in done.body, false);
    assert.equal(await balance(), OPENING - CONTRIBUTION);
    const tooMuch = await contracted(server.base, "POST", path, who("beto").token, {
        accountId: account(),
        amountInCents: OPENING,
    });
    assert.equal(tooMuch.status, 409);
    const foreign = await contracted(server.base, "POST", path, who("ana").token, {
        accountId: account(),
        amountInCents: 1,
    });
    assert.equal(foreign.status, 422);
    assert.equal(await balance(), OPENING - CONTRIBUTION);
});

void test("E2E inversiones paso 4: el rendimiento con signo acumula y el detalle suma ambos totales", async () => {
    const path = `${API}/inversiones/${investment()}/rendimientos`;
    assert.equal((await contracted(server.base, "POST", path, who("beto").token, { amountInCents: 1 })).status, 403);
    assert.equal((await contracted(server.base, "POST", path, who("ana").token, { amountInCents: 500 })).status, 201);
    const loss = await contracted(server.base, "POST", path, who("ana").token, { amountInCents: -200 });
    assert.equal(loss.status, 201);
    assert.equal(loss.body.totalReturnInCents, 300);
    const detail = await contracted(server.base, "GET", `${API}/inversiones/${investment()}`, who("beto").token);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.investedInCents, CONTRIBUTION);
    assert.equal(detail.body.totalReturnInCents, 300);
    assert.equal(
        (await contracted(server.base, "GET", `${API}/inversiones/${investment()}`, who("ajeno").token)).status,
        403,
    );
});

void test("E2E inversiones paso 5: los listados muestran el aporte y los dos rendimientos", async () => {
    const token = who("beto").token;
    const contributions = await contracted(server.base, "GET", `${API}/inversiones/${investment()}/aportes`, token);
    assert.equal(contributions.status, 200);
    assert.equal(contributions.body.total, 1);
    const returns = await contracted(server.base, "GET", `${API}/inversiones/${investment()}/rendimientos`, token);
    assert.equal(returns.body.total, 2);
    const listed = await contracted(server.base, "GET", `${API}/inversiones?grupo=${group()}`, token);
    assert.equal(listed.body.total, 1);
});

void test("E2E inversiones: cada paso corresponde a una operacion documentada", () => {
    const keys = new Set(OPENAPI_OPERATIONS.map((operation) => `${operation.method.toUpperCase()} ${operation.path}`));
    for (const key of [
        "POST /inversiones",
        "GET /inversiones",
        "GET /inversiones/{id}",
        "POST /inversiones/{id}/aportes",
        "GET /inversiones/{id}/aportes",
        "POST /inversiones/{id}/rendimientos",
        "GET /inversiones/{id}/rendimientos",
    ]) {
        assert.ok(keys.has(key), key);
    }
});
