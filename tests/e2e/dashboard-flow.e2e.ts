import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { OPENAPI_OPERATIONS } from "../../src/presentation/openapi/openapi.js";
import { fixedClockEnv } from "../support/e2e-clock.js";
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

type Json = Record<string, unknown>;

// El servidor arranca con el reloj fijo del 12 de diciembre de 2026: la ventana de pago y las mensualidades no dependen del dia real.
const run = randomUUID().slice(0, 8);
const people: { ana?: Person; beto?: Person } = {};
const state: { card?: string; group?: string } = {};

function who(name: keyof typeof people): Person {
    const person = people[name];
    assert.ok(person, `${name} must be registered by an earlier step`);
    return person;
}

before(async () => {
    await prepareDatabase();
    server = await startRealServer(fixedClockEnv());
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

const get = (token: string | undefined, path: string) => contracted(server.base, "GET", `${API}${path}`, token);
const post = (token: string | undefined, path: string, body: unknown) =>
    contracted(server.base, "POST", `${API}${path}`, token, body);

async function create(path: string, body: unknown, person: Person = who("ana")): Promise<string> {
    const reply = await post(person.token, path, body);
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return String(reply.body.id);
}

void test("E2E tablero paso 1: cuentas, tarjeta con compra a plazos, pago recurrente, hogar, prestamo y deuda personal", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    const ana = who("ana");
    const beto = who("beto");
    const debit = await create("/cuentas", { name: "Nomina e2e", type: "DEBIT" });
    await create(`/cuentas/${debit}/movimientos`, { type: "INCOME", amountInCents: 100_000, description: "Nomina" });
    state.card = await create("/cuentas", {
        name: "Visa e2e",
        type: "CREDIT",
        creditLimitInCents: 500_000,
        cutOffDay: 15,
        paymentDueDays: 20,
    });
    await create(`/cuentas/${state.card}/movimientos`, {
        type: "EXPENSE",
        amountInCents: 12_500,
        category: "ENTERTAINMENT",
        description: "Cine",
    });
    await create("/compras-plazos", {
        accountId: state.card,
        description: "Laptop",
        totalAmountInCents: 6_000,
        totalInstallments: 3,
        monthlyPaymentInCents: 2_000,
    });
    const weekday = new Date(Date.UTC(2026, 11, 12)).getUTCDay() || 7;
    await create("/pagos-recurrentes", {
        name: "Gimnasio",
        amountInCents: 5_000,
        frequency: "WEEKLY",
        payDay: weekday,
        accountId: debit,
    });

    state.group = await create("/grupohogares", { name: `Casa ${run}` });
    await joinByInvitation(
        (path, body) => post(ana.token, path, body),
        (path, body) => post(beto.token, path, body),
        state.group,
        "MEMBER",
        "",
    );
    const categories = await get(ana.token, "/categoriagastos");
    const categoryId = (categories.body.data as { id: string }[])[0].id;
    await create("/gastos", {
        groupId: state.group,
        categoryId,
        description: "Super",
        amountInCents: 8_000,
        split: [
            { userId: ana.id, amountInCents: 4_000 },
            { userId: beto.id, amountInCents: 4_000 },
        ],
    });
    await create("/prestamos", {
        groupId: state.group,
        lenderId: ana.id,
        borrowerId: beto.id,
        amountInCents: 10_000,
        description: "Prestamo",
    });

    const cash = await create("/cuentas", { name: "Efectivo e2e", type: "CASH" });
    await create(`/cuentas/${cash}/movimientos`, { type: "INCOME", amountInCents: 50_000, description: "Saldo" });
    const contact = await create("/contactos", { name: "Carlos" });
    const debt = await create("/deudas-personales", {
        contactId: contact,
        concept: "Cena",
        amountInCents: 20_000,
        source: { type: "CASH_LOAN", accountId: cash },
    });
    await create(`/deudas-personales/${debt}/cobros`, { amountInCents: 5_000 });
});

void test("E2E tablero paso 2: GET /tablero devuelve los valores esperados con la forma documentada", async () => {
    const reply = await get(who("ana").token, "/tablero");
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal(reply.headers.get("cache-control"), "no-store");
    const body = reply.body;
    assert.deepEqual(
        Object.keys(body).sort(),
        [
            "accounts",
            "generatedAt",
            "month",
            "monthMovements",
            "netInCents",
            "owed",
            "owes",
            "reconciled",
            "recentMovements",
            "today",
            "upcoming",
        ].sort(),
    );
    assert.deepEqual([body.today, body.month, body.reconciled], ["2026-12-12", "2026-12", true]);

    const owes = body.owes as Json;
    const [card] = owes.cards as Json[];
    assert.deepEqual(
        [
            card.name,
            card.usedCreditInCents,
            card.installmentDebtInCents,
            card.totalDebtInCents,
            card.nextPaymentDueDate,
            card.dueThisMonthInCents,
        ],
        ["Visa e2e", 14_500, 4_000, 18_500, "2027-01-04", 14_500],
    );
    assert.deepEqual(owes.month, {
        month: "2026-12",
        cardsInCents: 14_500,
        householdsInCents: 0,
        totalInCents: 14_500,
    });
    assert.deepEqual(
        [card.statementCutOffDate, card.statementDueDate, card.payableInCents, card.unbilledInCents],
        ["2026-11-15", "2026-12-05", 0, 14_500],
    );

    const owed = body.owed as Json;
    assert.deepEqual([owed.householdsInCents, owed.personalDebtsInCents, owed.totalInCents], [14_000, 15_000, 29_000]);
    assert.equal(body.netInCents, 29_000 - 14_500);
    assert.deepEqual(
        (owed.persons as Json[]).map((person) => [person.kind, person.name, person.owedToMeInCents]),
        [
            ["CONTACT", "Carlos", 15_000],
            ["USER", "beto", 14_000],
        ].sort((a, b) => Number(b[2]) - Number(a[2])),
    );

    assert.deepEqual(
        ((body.upcoming as Json).items as Json[]).map((item) => [item.kind, item.dueDate, item.amountInCents]),
        [
            ["RECURRING_PAYMENT", "2026-12-12", 5_000],
            ["INSTALLMENT", "2026-12-15", 2_000],
            ["RECURRING_PAYMENT", "2026-12-19", 5_000],
            ["RECURRING_PAYMENT", "2026-12-26", 5_000],
            ["RECURRING_PAYMENT", "2027-01-02", 5_000],
            ["RECURRING_PAYMENT", "2027-01-09", 5_000],
        ],
    );
    assert.equal((body.accounts as Json).creditUsedInCents, 14_500);
    assert.ok((body.recentMovements as Json[]).length >= 3);
    assert.ok(OPENAPI_OPERATIONS.some((operation) => operation.operationId === "getDashboardSummary"));
});

void test("E2E tablero paso 3: el otro usuario ve solo lo suyo y una consulta invalida da 400", async () => {
    const beto = who("beto");
    const body = (await get(beto.token, "/tablero")).body;
    const text = JSON.stringify(body);
    assert.ok(!text.includes("Visa e2e") && !text.includes("Carlos"));
    assert.deepEqual((body.accounts as Json).items, []);
    const owes = body.owes as Json;
    assert.equal((owes.month as Json).householdsInCents, 14_000);
    assert.equal((owes.persons as Json[])[0].name, "ana");
    assert.equal((body.owed as Json).totalInCents, 0);

    assert.equal((await get(who("ana").token, "/tablero?recentLimit=0")).status, 400);
    assert.equal((await get(undefined, "/tablero")).status, 401);
    assert.equal((await post(who("ana").token, "/tablero", {})).status, 405);
});
