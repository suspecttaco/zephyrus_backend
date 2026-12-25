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
const state: { cardId?: string; purchaseId?: string } = {};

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

const summaryOf = (token: string | undefined) =>
    contracted(server.base, "GET", `${API}/cuentas/${known(state.cardId, "card")}/resumen`, token);

void test("E2E resumen paso 1: tarjeta recien creada, con compra y sin deuda cargada", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    const card = await contracted(server.base, "POST", `${API}/accounts`, who("ana").token, {
        name: "Tarjeta e2e",
        type: "CREDIT",
        creditLimitInCents: 100_000,
        cutOffDay: 10,
        cutOffDayPurchaseCycle: "CLOSING",
    });
    assert.equal(card.status, 201);
    state.cardId = String(card.body.id);
    const empty = await summaryOf(who("ana").token);
    assert.equal(empty.status, 200);
    assert.deepEqual(
        [empty.body.availableCreditInCents, empty.body.totalDebtInCents, empty.body.pendingInstallments],
        [100_000, 0, []],
    );
    const created = await contracted(server.base, "POST", `${API}/compras-plazos`, who("ana").token, {
        accountId: state.cardId,
        description: "Laptop",
        totalAmountInCents: 12_000,
        totalInstallments: 12,
        monthlyPaymentInCents: 1_000,
    });
    assert.equal(created.status, 201);
    state.purchaseId = String(created.body.id);
    const withPurchase = await summaryOf(who("ana").token);
    assert.deepEqual(
        [
            withPurchase.body.balanceInCents,
            withPurchase.body.installmentDebtInCents,
            withPurchase.body.totalDebtInCents,
        ],
        [1_000, 11_000, 12_000],
    );
    assert.equal(withPurchase.body.nextInstallmentsTotalInCents, 1_000);
});

void test("E2E resumen paso 2: pagar es 409, adelantar no cambia la deuda total y un abono la baja", async () => {
    const base = `${API}/compras-plazos/${known(state.purchaseId, "purchase")}`;
    assert.equal((await contracted(server.base, "POST", `${base}/pagar`, who("ana").token, {})).status, 409);
    assert.equal(
        (await contracted(server.base, "POST", `${base}/adelantar`, who("ana").token, { count: 2 })).status,
        200,
    );
    const afterPay = await summaryOf(who("ana").token);
    assert.deepEqual(
        [afterPay.body.balanceInCents, afterPay.body.installmentDebtInCents, afterPay.body.totalDebtInCents],
        [3_000, 9_000, 12_000],
    );
    const row = (afterPay.body.pendingInstallments as Record<string, unknown>[])[0];
    assert.deepEqual([row.paidInstallments, row.advancedInstallments, row.remainingInstallments], [1, 2, 9]);
    const payback = await contracted(
        server.base,
        "POST",
        `${API}/accounts/${known(state.cardId, "card")}/movements`,
        who("ana").token,
        { type: "INCOME", amountInCents: 1_000, description: "abono" },
    );
    assert.equal(payback.status, 201);
    assert.equal((await summaryOf(who("ana").token)).body.totalDebtInCents, 11_000);
});

// El abono de 1000 sobrevive a la cancelacion: la tarjeta queda con saldo a favor, no en cero.
void test("E2E resumen paso 3: cancelar deja solo lo ya abonado y el resumen respeta al dueno", async () => {
    const base = `${API}/compras-plazos/${known(state.purchaseId, "purchase")}`;
    assert.equal((await contracted(server.base, "POST", `${base}/cancelar`, who("ana").token, {})).status, 200);
    const cancelled = await summaryOf(who("ana").token);
    assert.deepEqual(
        [cancelled.body.balanceInCents, cancelled.body.installmentDebtInCents, cancelled.body.pendingInstallments],
        [-1_000, 0, []],
    );
    assert.deepEqual(
        [cancelled.body.balanceInFavorInCents, cancelled.body.totalDebtInCents, cancelled.body.availableCreditInCents],
        [1_000, 0, 100_000],
    );
    assert.equal((await summaryOf(who("beto").token)).status, 404);
    assert.equal((await summaryOf(undefined)).status, 401);
    const withQuery = await contracted(
        server.base,
        "GET",
        `${API}/cuentas/${known(state.cardId, "card")}/resumen?x=1`,
        who("ana").token,
    );
    assert.equal(withQuery.status, 400);
});

void test("E2E resumen: la ruta esta documentada", () => {
    assert.ok(
        OPENAPI_OPERATIONS.some(
            (operation) => operation.method === "get" && operation.path === "/cuentas/{id}/resumen",
        ),
    );
});

void test("E2E resumen paso 4: el dueño con el id de la cuenta en mayúsculas recibe lo mismo y el ajeno, 404", async () => {
    const upper = known(state.cardId, "card").toUpperCase();
    const lowerSummary = await summaryOf(who("ana").token);
    const upperSummary = await contracted(server.base, "GET", `${API}/cuentas/${upper}/resumen`, who("ana").token);
    assert.equal(upperSummary.status, 200);
    assert.deepEqual(upperSummary.body, lowerSummary.body);
    const upperAccount = await contracted(server.base, "GET", `${API}/accounts/${upper}`, who("ana").token);
    assert.equal(upperAccount.status, 200);
    assert.equal(upperAccount.body.id, state.cardId);
    assert.equal((await contracted(server.base, "GET", `${API}/accounts/${upper}`, who("beto").token)).status, 404);
});
