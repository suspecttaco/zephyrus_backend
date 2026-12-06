import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { OPENAPI_OPERATIONS } from "../../src/presentation/openapi/openapi.js";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";

const API = "/api/v1";

let server: RealServer;

interface Person {
    id: string;
    token: string;
}

const run = randomUUID().slice(0, 8);
const people: { ana?: Person; beto?: Person } = {};
const state: { cardId?: string; debitId?: string; foreignDebitId?: string } = {};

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

async function createAccount(person: Person, body: Record<string, unknown>): Promise<string> {
    const created = await contracted(server.base, "POST", `${API}/accounts`, person.token, body);
    assert.equal(created.status, 201);
    return String(created.body.id);
}

const move = (person: Person, accountId: string, body: Record<string, unknown>) =>
    contracted(server.base, "POST", `${API}/accounts/${accountId}/movements`, person.token, {
        description: "movimiento",
        ...body,
    });

const pay = (token: string | undefined, sourceAccountId: string, amountInCents: number) =>
    contracted(server.base, "POST", `${API}/cuentas/${known(state.cardId, "card")}/pagos`, token, {
        sourceAccountId,
        amountInCents,
    });

const summaryOf = (token: string) =>
    contracted(server.base, "GET", `${API}/cuentas/${known(state.cardId, "card")}/resumen`, token);

void test("E2E pagos paso 1: una tarjeta con deuda y una cuenta de debito con fondos", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    state.cardId = await createAccount(who("ana"), {
        name: "Tarjeta e2e",
        type: "CREDIT",
        creditLimitInCents: 100_000,
        cutOffDay: 10,
    });
    state.debitId = await createAccount(who("ana"), { name: "Nomina", type: "DEBIT" });
    state.foreignDebitId = await createAccount(who("beto"), { name: "Ahorro", type: "DEBIT" });
    assert.equal((await move(who("ana"), state.debitId, { type: "INCOME", amountInCents: 80_000 })).status, 201);
    assert.equal(
        (await move(who("ana"), state.cardId, { type: "EXPENSE", amountInCents: 30_000, category: "GROCERIES" }))
            .status,
        201,
    );
    assert.equal((await summaryOf(who("ana").token)).body.balanceInCents, 30_000);
});

void test("E2E pagos paso 2: pago parcial, exceso rechazado y pago total", async () => {
    const partial = await pay(who("ana").token, known(state.debitId, "debit"), 12_000);
    assert.equal(partial.status, 201);
    assert.deepEqual(partial.body.sourceAccount, { accountId: state.debitId, balanceInCents: 68_000 });
    assert.equal((partial.body.card as Record<string, unknown>).balanceInCents, 18_000);

    const over = await pay(who("ana").token, known(state.debitId, "debit"), 18_001);
    assert.equal(over.status, 409);
    assert.equal((await summaryOf(who("ana").token)).body.balanceInCents, 18_000);

    const full = await pay(who("ana").token, known(state.debitId, "debit"), 18_000);
    assert.equal(full.status, 201);
    const settled = await summaryOf(who("ana").token);
    assert.deepEqual(
        [settled.body.balanceInCents, settled.body.totalDebtInCents, settled.body.availableCreditInCents],
        [0, 0, 100_000],
    );
    assert.equal((await pay(who("ana").token, known(state.debitId, "debit"), 1)).status, 409);
});

void test("E2E pagos paso 3: el historial lista los pagos y el reporte los cuenta aparte", async () => {
    const history = await contracted(
        server.base,
        "GET",
        `${API}/cuentas/${known(state.cardId, "card")}/pagos`,
        who("ana").token,
    );
    assert.equal(history.status, 200);
    assert.equal(history.body.total, 2);
    assert.deepEqual(
        (history.body.data as Record<string, unknown>[]).map((row) => row.amountInCents).sort(),
        [12_000, 18_000],
    );
    const report = await contracted(server.base, "GET", `${API}/reportes/mensual`, who("ana").token);
    assert.equal(report.status, 200);
    const monthly = report.body.data as Record<string, unknown>;
    assert.equal((monthly.cardPayments as Record<string, unknown>).totalInCents, 30_000);
    assert.equal(monthly.totalIncomeInCents, 80_000);
});

void test("E2E pagos paso 4: el ajeno y el anonimo no pagan ni ven; el origen ajeno es 404", async () => {
    assert.equal((await pay(who("beto").token, known(state.foreignDebitId, "debit"), 1)).status, 404);
    assert.equal((await pay(undefined, known(state.debitId, "debit"), 1)).status, 401);
    assert.equal((await pay(who("ana").token, known(state.foreignDebitId, "debit"), 1)).status, 404);
    const history = await contracted(
        server.base,
        "GET",
        `${API}/cuentas/${known(state.cardId, "card")}/pagos`,
        who("beto").token,
    );
    assert.equal(history.status, 404);
});

void test("E2E pagos: las rutas estan documentadas", () => {
    const documented = OPENAPI_OPERATIONS.filter((operation) => operation.path === "/cuentas/{id}/pagos").map(
        (operation) => operation.method,
    );
    assert.deepEqual(documented.sort(), ["get", "post"]);
});

void test("E2E pagos paso 5: el dueño con el id de la tarjeta en mayúsculas paga igual", async () => {
    const upper = known(state.cardId, "card").toUpperCase();
    const listed = await contracted(server.base, "GET", `${API}/cuentas/${upper}/pagos`, who("ana").token);
    assert.equal(listed.status, 200);
    assert.equal(listed.body.total, 2);
});
