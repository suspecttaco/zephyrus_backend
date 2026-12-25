import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fixedClockEnv } from "../support/e2e-clock.js";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";

const API = "/api/v1";
const MAZATLAN = "America/Mazatlan";

// Mediodia del 20 dic 2026 en Mazatlan: el reloj del servidor arranca aqui y sigue corriendo.
const DEC_20 = new Date("2026-12-20T19:00:00.000Z");
const JAN_7 = new Date("2027-01-07T19:00:00.000Z");

let server: RealServer;

interface Person {
    id: string;
    email: string;
    token: string;
}

type Json = Record<string, unknown>;

const run = randomUUID().slice(0, 8);
const people: { ana?: Person } = {};
const state: { azul?: string; visa?: string; debit?: string } = {};

function ana(): Person {
    assert.ok(people.ana, "ana must be registered by an earlier step");
    return people.ana;
}

function known(value: string | undefined, label: string): string {
    assert.ok(value, `${label} must exist`);
    return value;
}

before(async () => {
    await prepareDatabase();
    server = await startRealServer(fixedClockEnv(DEC_20));
});

after(async () => {
    await server.stop();
    await dropQueueKeys(server.queuePrefix);
});

const call = (method: string, path: string, body?: unknown) =>
    contracted(server.base, method, `${API}${path}`, ana().token, body);

async function createCard(name: string): Promise<string> {
    const card = await call("POST", "/accounts", {
        name,
        type: "CREDIT",
        creditLimitInCents: 1_000_000,
        cutOffDay: 6,
        cutOffDayPurchaseCycle: "NEXT",
        paymentDueDays: 20,
    });
    assert.equal(card.status, 201, JSON.stringify(card.body));
    return String(card.body.id);
}

async function spend(accountId: string, amountInCents: number, date: string): Promise<void> {
    const reply = await call("POST", `/accounts/${accountId}/movements`, {
        type: "EXPENSE",
        amountInCents,
        category: "ENTERTAINMENT",
        description: "Compra",
        date,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
}

async function board(): Promise<Json> {
    const reply = await call("GET", "/tablero");
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body;
}

const cardRow = (body: Json, id: string): Json =>
    ((body.owes as Json).cards as Json[]).find((card) => card.accountId === id) ?? assert.fail("card missing");
const cardPayments = (body: Json): Json[] =>
    ((body.upcoming as Json).items as Json[]).filter((item) => item.kind === "CARD_PAYMENT");
const statement = (row: Json) => [
    row.statementBalanceInCents,
    row.statementPaidInCents,
    row.payableInCents,
    row.unbilledInCents,
];

void test("E2E estado paso 1: ana en Mazatlan con la tarjeta del caso del humano y otra con un estado por pagar", async () => {
    const email = `ana-${run}@example.test`;
    const created = await contracted(server.base, "POST", `${API}/auth/register`, undefined, {
        email,
        password: PASSWORD,
        name: "ana",
    });
    assert.equal(created.status, 201);
    const login = await contracted(server.base, "POST", `${API}/auth/login`, undefined, { email, password: PASSWORD });
    assert.equal(login.status, 200);
    people.ana = { id: (created.body.user as { id: string }).id, email, token: String(login.body.accessToken) };
    const zone = await call("PATCH", `/usuarios/${ana().id}/preferencias`, { timeZone: MAZATLAN });
    assert.equal(zone.status, 200);

    state.azul = await createCard("BBVA Azul");
    state.visa = await createCard("Visa");
    const debit = await call("POST", "/accounts", { name: "Nomina", type: "DEBIT" });
    assert.equal(debit.status, 201);
    state.debit = String(debit.body.id);
    const funds = await call("POST", `/accounts/${state.debit}/movements`, {
        type: "INCOME",
        amountInCents: 500_000,
        description: "fondos",
    });
    assert.equal(funds.status, 201);

    await spend(known(state.azul, "azul"), 100_000, "2026-12-10T19:00:00.000Z");
    await spend(known(state.azul, "azul"), 82_483, "2026-12-18T19:00:00.000Z");
    await spend(known(state.visa, "visa"), 100_000, "2026-11-20T19:00:00.000Z");
    await spend(known(state.visa, "visa"), 30_000, "2026-12-10T19:00:00.000Z");
});

void test("E2E estado paso 2: el estado cerrado en cero no genera pago y lo gastado despues del corte se suma al mes", async () => {
    const body = await board();
    const azul = cardRow(body, known(state.azul, "azul"));
    assert.deepEqual(statement(azul), [0, 0, 0, 182_483]);
    assert.deepEqual(
        [azul.usedCreditInCents, azul.dueThisMonthInCents, azul.statementDueDate],
        [182_483, 182_483, "2026-12-26"],
    );
    const visa = cardRow(body, known(state.visa, "visa"));
    assert.deepEqual(statement(visa), [100_000, 0, 100_000, 30_000]);
    assert.deepEqual(
        cardPayments(body).map((item) => [item.accountName, item.dueDate, item.amountInCents, item.overdue]),
        [["Visa", "2026-12-26", 100_000, false]],
    );
    assert.equal(((body.owes as Json).month as Json).cardsInCents, 182_483 + 130_000);

    const cutoffs = await call("GET", "/cuentas/cortes");
    assert.equal(cutoffs.status, 200);
    const rows = cutoffs.body as unknown as Json[];
    const azulRow = rows.find((row) => row.accountId === state.azul) ?? assert.fail("azul row");
    assert.deepEqual(statement(azulRow), [0, 0, 0, 182_483]);
    assert.equal(azulRow.balanceInCents, 182_483);
});

void test("E2E estado paso 3: un pago parcial baja el estado y el ciclo cerrado lo refleja", async () => {
    const paid = await call("POST", `/cuentas/${known(state.visa, "visa")}/pagos`, {
        sourceAccountId: state.debit,
        amountInCents: 40_000,
    });
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    const body = await board();
    assert.deepEqual(statement(cardRow(body, known(state.visa, "visa"))), [100_000, 40_000, 60_000, 30_000]);
    assert.equal(cardPayments(body)[0].amountInCents, 60_000);

    const cycle = await call("GET", `/cuentas/${known(state.visa, "visa")}/ciclos?cutOffDate=2026-12-06`);
    assert.equal(cycle.status, 200, JSON.stringify(cycle.body));
    const totals = cycle.body.totals as Json;
    assert.deepEqual(
        [totals.statementBalanceInCents, totals.statementPaidInCents, totals.payableInCents],
        [100_000, 40_000, 60_000],
    );
});

void test("E2E estado paso 4: el 7 de enero el estado nuevo toma los cargos de diciembre y vence el 26 de enero", async () => {
    await server.stop();
    await dropQueueKeys(server.queuePrefix);
    server = await startRealServer(fixedClockEnv(JAN_7));
    const login = await contracted(server.base, "POST", `${API}/auth/login`, undefined, {
        email: ana().email,
        password: PASSWORD,
    });
    assert.equal(login.status, 200);
    ana().token = String(login.body.accessToken);

    const body = await board();
    assert.deepEqual(statement(cardRow(body, known(state.azul, "azul"))), [182_483, 0, 182_483, 0]);
    assert.deepEqual(statement(cardRow(body, known(state.visa, "visa"))), [90_000, 0, 90_000, 0]);
    assert.equal(cardRow(body, known(state.azul, "azul")).statementDueDate, "2027-01-26");
    assert.equal(((body.owes as Json).month as Json).cardsInCents, 272_483);
});
