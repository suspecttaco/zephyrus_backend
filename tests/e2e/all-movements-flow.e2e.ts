import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { todayIn } from "../../src/application/business-date.js";
import { civilToIso } from "../../src/domain/civil-date.js";
import { OPENAPI_OPERATIONS } from "../../src/presentation/openapi/openapi.js";
import { E2E_NOW, fixedClockEnv } from "../support/e2e-clock.js";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";
import { DEFAULT_TIME_ZONE } from "../../src/domain/time-zone-catalog.js";

const API = "/api/v1";

let server: RealServer;

interface Person {
    id: string;
    token: string;
}

type Json = Record<string, unknown>;

// El servidor arranca con el reloj fijo en E2E_NOW: el ciclo, la mensualidad y la ocurrencia no dependen del día real.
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
const rows = (body: Json): Json[] => body.data as Json[];

async function create(path: string, body: unknown): Promise<string> {
    const reply = await post(who("ana").token, path, body);
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return String(reply.body.id);
}

void test("E2E movimientos paso 1: cuentas, gastos, transferencias, abono, compra a plazos y pago recurrente", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    state.debit = await create("/cuentas", { name: "Nomina e2e", type: "DEBIT" });
    state.savings = await create("/cuentas", { name: "Ahorro e2e", type: "DEBIT" });
    state.card = await create("/cuentas", {
        name: "Visa e2e",
        type: "CREDIT",
        creditLimitInCents: 500_000,
        cutOffDay: 15,
        paymentDueDays: 20,
    });
    const debit = `/cuentas/${state.debit}/movimientos`;
    await create(debit, { type: "INCOME", amountInCents: 100_000, description: "Nomina" });
    await create(debit, { type: "EXPENSE", amountInCents: 3_000, category: "GROCERIES", description: "Super" });
    state.transferId = await create(debit, {
        type: "TRANSFER",
        amountInCents: 5_000,
        description: "Ahorro",
        destinationAccountId: state.savings,
    });
    await create(`/cuentas/${state.card}/movimientos`, {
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
    const today = todayIn(E2E_NOW, DEFAULT_TIME_ZONE);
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
    assert.equal(everything.body.total, 6);
    const expected = rows(everything.body).map((row) => String(row.id));
    assert.equal(new Set(expected).size, 6);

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
    assert.equal(card.body.total, 3);
    const both = await get(
        token,
        `/movimientos?accountIds=${known(state.card, "card")},${known(state.debit, "debit")}`,
    );
    assert.equal(both.body.total, 6);
    const filtered = await get(token, "/movimientos?type=INCOME");
    assert.deepEqual(
        rows(filtered.body).map((row) => row.description),
        ["Nomina"],
    );
    const perAccount = await get(token, `/cuentas/${known(state.card, "card")}/movimientos`);
    assert.equal(perAccount.body.total, 3);
    assert.equal(((await get(who("beto").token, "/movimientos")).body as Json).total, 0);
});

void test("E2E movimientos paso 3: el ciclo actual trae reales con la mensualidad cargada y el recurrente proyectado, y navega", async () => {
    const token = who("ana").token;
    const card = known(state.card, "card");
    const current = await get(token, `/cuentas/${card}/ciclos`);
    assert.equal(current.status, 200);
    const cycle = current.body.cycle as Json;
    assert.equal(cycle.status, "CURRENT");
    assert.equal(current.body.total, 3);
    assert.deepEqual(
        rows(current.body)
            .map((row) => row.description)
            .sort(),
        ["Cargo de mensualidad 1/3: Laptop", "Cine", "Pago de tarjeta: Visa e2e"],
    );
    const projected = current.body.projected as Json[];
    assert.equal(
        projected.find((item) => item.kind === "INSTALLMENT"),
        undefined,
    );
    const recurring = projected.find((item) => item.kind === "RECURRING_PAYMENT");
    assert.ok(recurring);
    assert.deepEqual(
        [recurring.description, recurring.date, recurring.occurrenceStatus, recurring.amountInCents],
        ["Gimnasio", civilToIso(todayIn(E2E_NOW, DEFAULT_TIME_ZONE)), "UPCOMING", 5_000],
    );
    const totals = current.body.totals as Json;
    const projectedSum = projected.reduce((sum, item) => sum + Number(item.amountInCents), 0);
    assert.deepEqual(
        [totals.chargesInCents, totals.chargesCount, totals.creditsInCents, totals.creditsCount],
        [14_500, 2, 2_000, 1],
    );
    assert.equal(totals.projectedInCents, projectedSum);
    assert.equal(totals.projectedCount, projected.length);
    assert.equal(totals.cycleTotalInCents, 14_500 + projectedSum);

    const next = await get(
        token,
        `/cuentas/${card}/ciclos?cutOffDate=${String((current.body.next as Json).cutOffDate)}`,
    );
    assert.equal(next.status, 200);
    assert.equal((next.body.cycle as Json).status, "FUTURE");
    assert.equal(next.body.total, 0);
    const installment = (next.body.projected as Json[]).find((item) => item.kind === "INSTALLMENT");
    assert.deepEqual(
        [installment?.date, installment?.installmentNumber, installment?.totalInstallments, installment?.amountInCents],
        [cycle.cutOffDate, 2, 3, 2_000],
    );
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

void test("E2E movimientos paso 5: busqueda por texto y totales contra PostgreSQL real", async () => {
    const token = who("ana").token;
    const savings = known(state.savings, "savings");
    const income = (description: string, amountInCents: number, date: string) =>
        create(`/cuentas/${savings}/movimientos`, { type: "INCOME", amountInCents, description, date });
    await income("Reembolso 100% real", 40_000, "2026-11-20T18:00:00.000Z");
    await income("Regalo ñandú", 7_000, "2026-11-21T18:00:00.000Z");
    await income("a_b ahorro", 1_000, "2026-11-22T18:00:00.000Z");
    await income("C:\\dir backup", 500, "2026-11-23T18:00:00.000Z");
    const search = async (query: string) => (await get(token, `/movimientos?${query}`)).body;
    const names = (body: Json): unknown[] => rows(body).map((row) => row.description);

    assert.deepEqual(names(await search("q=100%25")), ["Reembolso 100% real"]);
    assert.deepEqual(names(await search("q=%C3%91AND%C3%9A")), ["Regalo ñandú"]);
    assert.deepEqual(names(await search("q=_")), ["a_b ahorro"]);
    assert.deepEqual(names(await search("q=%5C")), ["C:\\dir backup"]);
    assert.deepEqual(names(await search("q=NOMINA")), ["Nomina"]);
    assert.deepEqual(names(await search("q=n%C3%B3mina")), ["Nomina"]);
    const injection = await search(`q=${encodeURIComponent("'; DROP TABLE movements; --")}`);
    assert.equal(injection.total, 0);
    assert.equal((await search("q=%20SUPER%20")).total, 1);
    assert.equal((await search("q=super")).total, 1);

    const all = await search("includeTotals=true&limit=1");
    assert.equal(all.total, 10);
    assert.deepEqual(all.totals, {
        incomeInCents: 148_500,
        expenseInCents: 17_500,
        transferInCents: 7_000,
        netInCents: 131_000,
        incomeCount: 5,
        expenseCount: 3,
        transferCount: 2,
    });
    const page2 = await search("includeTotals=true&limit=1&page=2");
    assert.deepEqual(page2.totals, all.totals);

    const ranged = await search("includeTotals=true&from=2026-11-21T00:00:00Z&to=2026-11-23T00:00:00Z");
    assert.deepEqual(ranged.totals, {
        incomeInCents: 8_000,
        expenseInCents: 0,
        transferInCents: 0,
        netInCents: 8_000,
        incomeCount: 2,
        expenseCount: 0,
        transferCount: 0,
    });
    assert.equal(ranged.total, 2);
    const transfers = await search("includeTotals=true&type=TRANSFER");
    assert.deepEqual([transfers.total, (transfers.totals as Json).transferCount], [2, 2]);
    assert.equal((transfers.totals as Json).transferInCents, 7_000);
    const combined = await search("includeTotals=true&q=%C3%91ANDU&type=INCOME&from=2026-11-01T00:00:00Z");
    assert.equal(combined.total, 1);

    const perAccount = await get(token, `/cuentas/${savings}/movimientos?includeTotals=true&limit=1`);
    assert.equal(perAccount.status, 200);
    assert.equal(perAccount.body.total, 5);
    assert.deepEqual(perAccount.body.totals, {
        incomeInCents: 48_500,
        expenseInCents: 0,
        transferInCents: 5_000,
        netInCents: 48_500,
        incomeCount: 4,
        expenseCount: 0,
        transferCount: 1,
    });
    const found = await get(token, `/cuentas/${savings}/movimientos?q=%C3%91AND%C3%9A&includeTotals=true`);
    assert.deepEqual(names(found.body), ["Regalo ñandú"]);

    const outsider = who("beto").token;
    const foreign = await get(outsider, `/movimientos?accountIds=${savings}&q=ahorro&includeTotals=true`);
    const ghost = await get(outsider, `/movimientos?accountIds=${randomUUID()}`);
    assert.deepEqual([foreign.status, ghost.status], [404, 404]);
    assert.deepEqual(foreign.body, ghost.body);
    assert.equal((await get(outsider, `/cuentas/${savings}/movimientos?q=ahorro&includeTotals=true`)).status, 404);
    const empty = await get(outsider, "/movimientos?q=nomina&includeTotals=true");
    assert.equal(empty.body.total, 0);
    assert.equal((empty.body.totals as Json).incomeCount, 0);
    assert.equal((await get(token, "/movimientos?q=")).status, 400);
    assert.equal((await get(token, "/movimientos?includeTotals=1")).status, 400);
    assert.equal(((await get(token, "/movimientos")).body as Json).total, 10);
});

void test("E2E movimientos: las dos rutas estan documentadas", () => {
    const documented = OPENAPI_OPERATIONS.filter(
        (operation) => operation.path === "/movimientos" || operation.path === "/cuentas/{id}/ciclos",
    );
    assert.equal(documented.length, 2);
});
