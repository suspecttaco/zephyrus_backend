import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { OPENAPI_OPERATIONS } from "../../src/presentation/openapi/openapi.js";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";

const API = "/api/v1";
const DEBTS = `${API}/deudas-personales`;

let server: RealServer;

interface Person {
    token: string;
}

const run = randomUUID().slice(0, 8);
const people: { ana?: Person; beto?: Person } = {};
const state: { cash?: string; card?: string; contact?: string; shared?: string; loan?: string; msi?: string } = {};

const who = (name: keyof typeof people): string => {
    const person = people[name];
    assert.ok(person, `${name} must be registered by an earlier step`);
    return person.token;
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
    return { token: String(login.body.accessToken) };
}

const monthly = async (token: string) =>
    (await call(token, "GET", `${API}/reportes/mensual`)).body.data as Record<string, unknown>;

void test("E2E deudas paso 1: cuentas, contacto, gasto compartido y cobros parcial y total", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    const token = who("ana");
    const cash = await call(token, "POST", `${API}/accounts`, { name: "Efectivo", type: "CASH" });
    state.cash = String(cash.body.id);
    state.card = String(
        (
            await call(token, "POST", `${API}/accounts`, {
                name: "Visa",
                type: "CREDIT",
                creditLimitInCents: 500_000,
                cutOffDay: 10,
                // CLOSING: pagar el mismo dia del corte sigue siendo posible, sin depender de la fecha real de la corrida.
                cutOffDayPurchaseCycle: "CLOSING",
                paymentDueDays: 20,
            })
        ).body.id,
    );
    const income = await call(token, "POST", `${API}/accounts/${state.cash}/movements`, {
        type: "INCOME",
        amountInCents: 5_000,
        description: "Saldo",
    });
    assert.equal(income.status, 201);
    state.contact = String((await call(token, "POST", `${API}/contactos`, { name: "Eva" })).body.id);

    const shared = await call(token, "POST", DEBTS, {
        contactId: state.contact,
        concept: "Cena",
        amountInCents: 300,
        source: { type: "NEW_EXPENSE", accountId: state.cash, spentInCents: 500, description: "Cena" },
    });
    assert.equal(shared.status, 201);
    state.shared = String(shared.body.id);
    const first = await call(token, "POST", `${DEBTS}/${state.shared}/cobros`, { amountInCents: 100 });
    assert.equal(first.status, 201);
    const last = await call(token, "POST", `${DEBTS}/${state.shared}/cobros`, { amountInCents: 200 });
    assert.equal(last.status, 201);
    assert.equal((last.body.debt as Record<string, unknown>).status, "SETTLED");
    assert.equal((await call(token, "POST", `${DEBTS}/${state.shared}/cobros`, { amountInCents: 1 })).status, 409);
});

void test("E2E deudas paso 2: prestamo de efectivo con devoluciones, no anulable, y reportes", async () => {
    const token = who("ana");
    const loan = await call(token, "POST", DEBTS, {
        contactId: state.contact,
        concept: "Taxi",
        amountInCents: 400,
        source: { type: "CASH_LOAN", accountId: state.cash },
    });
    assert.equal(loan.status, 201);
    state.loan = String(loan.body.id);
    assert.equal((await call(token, "POST", `${DEBTS}/${state.loan}/anular`, {})).status, 409);
    assert.equal((await call(token, "POST", `${DEBTS}/${state.loan}/cobros`, { amountInCents: 100 })).status, 201);
    assert.equal((await call(token, "POST", `${DEBTS}/${state.loan}/cobros`, { amountInCents: 300 })).status, 201);
    const report = await monthly(token);
    assert.equal(report.totalExpensesInCents, 500);
    assert.equal(report.reimbursementsInCents, 300);
    assert.equal(report.cashLoansInCents, 400);
    assert.equal(report.loanRepaymentsInCents, 400);
    const account = await call(token, "GET", `${API}/accounts/${known(state.cash, "cash")}`);
    assert.equal(account.body.balanceInCents, 5_000 - 500 + 300);
});

void test("E2E deudas paso 3: idempotencia, compra a plazos y resumen", async () => {
    const token = who("ana");
    const body = {
        contactId: state.contact,
        concept: "Otro",
        amountInCents: 50,
        source: { type: "CASH_LOAN", accountId: state.cash },
    };
    const headers = { "Idempotency-Key": `clave-${run}-1` };
    assert.equal((await call(token, "POST", DEBTS, body, headers)).status, 201);
    assert.equal((await call(token, "POST", DEBTS, body, headers)).status, 200);
    assert.equal((await call(token, "POST", DEBTS, { ...body, amountInCents: 60 }, headers)).status, 409);

    const bought = await call(token, "POST", `${API}/compras-plazos`, {
        accountId: state.card,
        description: "Laptop",
        totalAmountInCents: 3_000,
        totalInstallments: 10,
        monthlyPaymentInCents: 300,
    });
    assert.equal(bought.status, 201);
    const msi = await call(token, "POST", DEBTS, {
        contactId: state.contact,
        concept: "Laptop",
        amountInCents: 1_000,
        source: { type: "INSTALLMENT_PURCHASE", installmentPurchaseId: bought.body.id },
    });
    assert.equal(msi.status, 201);
    state.msi = String(msi.body.id);
    assert.equal(
        (await call(token, "POST", `${API}/compras-plazos/${String(bought.body.id)}/pagar`, undefined)).status,
        200,
    );
    assert.equal((await call(token, "GET", `${DEBTS}/${state.msi}`)).body.dueNowInCents, 100);
    const summary = await call(token, "GET", `${DEBTS}/resumen`);
    assert.equal(summary.status, 200);
    assert.equal((await call(token, "GET", `${DEBTS}?estado=ACTIVE`)).body.total, 2);
});

void test("E2E deudas paso 4: el ajeno y el anonimo no ven ni tocan", async () => {
    const shared = `${DEBTS}/${known(state.shared, "shared")}`;
    const beto = who("beto");
    assert.equal((await call(beto, "GET", shared)).status, 404);
    assert.equal((await call(beto, "POST", `${shared}/cobros`, { amountInCents: 1 })).status, 404);
    assert.equal((await call(beto, "POST", `${shared}/anular`, {})).status, 404);
    assert.equal((await call(beto, "GET", DEBTS)).body.total, 0);
    assert.equal((await call(undefined, "GET", shared)).status, 401);
    assert.equal((await call(who("ana"), "GET", `${DEBTS}/no-es-uuid`)).status, 404);
});

void test("E2E deudas: las siete rutas estan documentadas", () => {
    const documented = OPENAPI_OPERATIONS.filter((operation) => operation.path.startsWith("/deudas-personales"));
    assert.equal(documented.length, 7);
});
