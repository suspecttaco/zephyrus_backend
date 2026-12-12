import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { todayIn } from "../../src/application/business-date.js";
import { civilToIso } from "../../src/domain/civil-date.js";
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

type Json = Record<string, unknown>;

const run = randomUUID().slice(0, 8);
const people: { ana?: Person; beto?: Person } = {};
const state: { debit?: string; card?: string; savings?: string; transferId?: string; paymentId?: string } = {};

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

const get = (token: string | undefined, path: string) => contracted(server.base, "GET", `${API}${path}`, token);
const post = (token: string | undefined, path: string, body: unknown) =>
    contracted(server.base, "POST", `${API}${path}`, token, body);
const rows = (body: Json): Json[] => body.data as Json[];

async function create(path: string, body: unknown): Promise<string> {
    const reply = await post(who("ana").token, path, body);
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return String(reply.body.id);
}

void test("E2E movimientos paso 1: cuentas, gastos, transferencias, abono, compra a plazos y pago recurrente", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    state.debit = await create("/accounts", { name: "Nomina e2e", type: "DEBIT" });
    state.savings = await create("/accounts", { name: "Ahorro e2e", type: "DEBIT" });
    state.card = await create("/accounts", {
        name: "Visa e2e",
        type: "CREDIT",
        creditLimitInCents: 500_000,
        cutOffDay: 15,
        paymentDueDays: 20,
    });
    const debit = `/accounts/${state.debit}/movements`;
    await create(debit, { type: "INCOME", amountInCents: 100_000, description: "Nomina" });
    await create(debit, { type: "EXPENSE", amountInCents: 3_000, category: "GROCERIES", description: "Super" });
    state.transferId = await create(debit, {
        type: "TRANSFER",
        amountInCents: 5_000,
        description: "Ahorro",
        destinationAccountId: state.savings,
    });
    await create(`/accounts/${state.card}/movements`, {
        type: "EXPENSE",
        amountInCents: 12_500,
        category: "ENTERTAINMENT",
        description: "Cine",
    });
    const payment = await post(who("ana").token, `/cuentas/${state.card}/pagos`, {
        sourceAccountId: state.debit,
        amountInCents: 2_000,
    });
    assert.equal(payment.status, 201, JSON.stringify(payment.body));
    state.paymentId = String((payment.body.payment as Json).id);
    await create("/compras-plazos", {
        accountId: state.card,
        description: "Laptop",
        totalAmountInCents: 6_000,
        totalInstallments: 3,
        monthlyPaymentInCents: 2_000,
    });
    const today = todayIn(new Date());
    const weekday = new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay() || 7;
    await create("/pagos-recurrentes", {
        name: "Gimnasio",
        amountInCents: 5_000,
        frequency: "WEEKLY",
        payDay: weekday,
        accountId: state.card,
    });
});

void test("E2E movimientos paso 2: el listado global pagina sin repetir ni omitir y la transferencia sale una vez con nombres", async () => {
    const token = who("ana").token;
    const everything = await get(token, "/movimientos?limit=50");
    assert.equal(everything.status, 200);
    assert.equal(everything.headers.get("cache-control"), "no-store");
    assert.equal(everything.body.total, 5);
    const expected = rows(everything.body).map((row) => String(row.id));
    assert.equal(new Set(expected).size, 5);

    const walked: string[] = [];
    for (const page of [1, 2, 3]) {
        const reply = await get(token, `/movimientos?limit=2&page=${String(page)}`);
        assert.equal(reply.body.totalPages, 3);
        walked.push(...rows(reply.body).map((row) => String(row.id)));
    }
    assert.deepEqual(walked, expected);
    const asc = await get(token, "/movimientos?limit=50&order=asc");
    assert.deepEqual(
        rows(asc.body).map((row) => String(row.id)),
        [...expected].reverse(),
    );

    const payment = rows(everything.body).find((row) => row.id === state.paymentId);
    assert.ok(payment);
    assert.deepEqual([payment.accountName, payment.destinationAccountName], ["Nomina e2e", "Visa e2e"]);
    const transfer = rows(everything.body).find((row) => row.id === state.transferId);
    assert.equal(transfer?.destinationAccountName, "Ahorro e2e");
    assert.equal(rows(everything.body).filter((row) => row.type === "TRANSFER").length, 2);

    const card = await get(token, `/movimientos?accountIds=${known(state.card, "card")}`);
    assert.equal(card.body.total, 2);
    const both = await get(
        token,
        `/movimientos?accountIds=${known(state.card, "card")},${known(state.debit, "debit")}`,
    );
    assert.equal(both.body.total, 5);
    const filtered = await get(token, "/movimientos?type=INCOME");
    assert.deepEqual(
        rows(filtered.body).map((row) => row.description),
        ["Nomina"],
    );
    const perAccount = await get(token, `/accounts/${known(state.card, "card")}/movements`);
    assert.equal(perAccount.body.total, 2);
    assert.equal(((await get(who("beto").token, "/movimientos")).body as Json).total, 0);
});

void test("E2E movimientos paso 3: el ciclo actual trae reales, la mensualidad y el pago recurrente proyectados, y navega", async () => {
    const token = who("ana").token;
    const card = known(state.card, "card");
    const current = await get(token, `/cuentas/${card}/ciclos`);
    assert.equal(current.status, 200);
    const cycle = current.body.cycle as Json;
    assert.equal(cycle.status, "CURRENT");
    assert.equal(current.body.total, 2);
    assert.deepEqual(
        rows(current.body)
            .map((row) => row.description)
            .sort(),
        ["Card payment: Visa e2e", "Cine"],
    );
    const projected = current.body.projected as Json[];
    const installment = projected.find((item) => item.kind === "INSTALLMENT");
    assert.ok(installment);
    assert.equal(installment.date, cycle.cutOffDate);
    assert.deepEqual(
        [installment.installmentNumber, installment.totalInstallments, installment.amountInCents],
        [1, 3, 2_000],
    );
    const recurring = projected.find((item) => item.kind === "RECURRING_PAYMENT");
    assert.ok(recurring);
    assert.deepEqual(
        [recurring.description, recurring.date, recurring.occurrenceStatus, recurring.amountInCents],
        ["Gimnasio", civilToIso(todayIn(new Date())), "UPCOMING", 5_000],
    );
    const totals = current.body.totals as Json;
    const projectedSum = projected.reduce((sum, item) => sum + Number(item.amountInCents), 0);
    assert.deepEqual(
        [totals.chargesInCents, totals.chargesCount, totals.creditsInCents, totals.creditsCount],
        [12_500, 1, 2_000, 1],
    );
    assert.equal(totals.projectedInCents, projectedSum);
    assert.equal(totals.projectedCount, projected.length);
    assert.equal(totals.cycleTotalInCents, 12_500 + projectedSum);

    const next = await get(
        token,
        `/cuentas/${card}/ciclos?cutOffDate=${String((current.body.next as Json).cutOffDate)}`,
    );
    assert.equal(next.status, 200);
    assert.equal((next.body.cycle as Json).status, "FUTURE");
    assert.equal(next.body.total, 0);
    assert.equal((next.body.projected as Json[]).find((item) => item.kind === "INSTALLMENT")?.installmentNumber, 2);
    const back = await get(
        token,
        `/cuentas/${card}/ciclos?cutOffDate=${String((next.body.previous as Json).cutOffDate)}`,
    );
    assert.equal((back.body.cycle as Json).cutOffDate, cycle.cutOffDate);
    const past = await get(
        token,
        `/cuentas/${card}/ciclos?cutOffDate=${String((current.body.previous as Json).cutOffDate)}`,
    );
    assert.equal((past.body.cycle as Json).status, "CLOSED");
    assert.deepEqual(past.body.projected, []);
});

void test("E2E movimientos paso 4: 404 uniforme para el ajeno, 409 sin ciclo, 400, 401 y 405", async () => {
    const card = known(state.card, "card");
    const strangerList = await get(who("beto").token, `/movimientos?accountIds=${card}`);
    const strangerCycle = await get(who("beto").token, `/cuentas/${card}/ciclos`);
    const ghost = await get(who("beto").token, `/movimientos?accountIds=${randomUUID()}`);
    assert.deepEqual([strangerList.status, strangerCycle.status, ghost.status], [404, 404, 404]);
    assert.deepEqual(strangerList.body, ghost.body);
    assert.equal((await get(who("ana").token, `/cuentas/${known(state.debit, "debit")}/ciclos`)).status, 409);
    assert.equal((await get(who("ana").token, "/movimientos?limit=201")).status, 400);
    assert.equal((await get(who("ana").token, "/movimientos?page=102&limit=200")).status, 400);
    assert.equal((await get(who("ana").token, `/cuentas/${card}/ciclos?cutOffDate=1999-01-15`)).status, 400);
    assert.equal((await get(undefined, "/movimientos")).status, 401);
    assert.equal((await get(undefined, `/cuentas/${card}/ciclos`)).status, 401);
    assert.equal((await post(who("ana").token, "/movimientos", {})).status, 405);
    assert.equal((await post(who("ana").token, `/cuentas/${card}/ciclos`, {})).status, 405);
});

void test("E2E movimientos: las dos rutas estan documentadas", () => {
    const documented = OPENAPI_OPERATIONS.filter(
        (operation) => operation.path === "/movimientos" || operation.path === "/cuentas/{id}/ciclos",
    );
    assert.equal(documented.length, 2);
});
