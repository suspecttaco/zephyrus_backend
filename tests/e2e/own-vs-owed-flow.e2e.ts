import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { OPENAPI_OPERATIONS } from "../../src/presentation/openapi/openapi.js";
import { fixedClockEnv } from "../support/e2e-clock.js";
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
const state: { card?: string; debit?: string; dinnerDebt?: string } = {};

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

async function create(path: string, body: unknown): Promise<string> {
    const reply = await post(who("ana").token, path, body);
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return String(reply.body.id);
}

const pick = (source: Json, keys: string[]): unknown[] => keys.map((key) => source[key]);
const OWED = ["owedToMeInCents", "ownShareInCents"];

void test("E2E por cobrar paso 1: tarjeta con gasto y compra a plazos, debito con prestamo y deudas de Eva", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    state.card = await create("/accounts", {
        name: "Tarjeta Azul",
        type: "CREDIT",
        creditLimitInCents: 1_000_000,
        cutOffDay: 15,
        paymentDueDays: 20,
    });
    state.debit = await create("/accounts", { name: "Nomina", type: "DEBIT" });
    await create(`/accounts/${state.debit}/movements`, {
        type: "INCOME",
        amountInCents: 100_000,
        description: "Nomina",
    });
    const contactId = await create("/contactos", { name: "Eva" });
    const dinner = await create(`/accounts/${state.card}/movements`, {
        type: "EXPENSE",
        amountInCents: 100_000,
        description: "Cena",
    });
    const purchase = await create("/compras-plazos", {
        accountId: state.card,
        description: "Laptop",
        totalAmountInCents: 240_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 40_000,
    });
    state.dinnerDebt = await create("/deudas-personales", {
        contactId,
        concept: "Cena",
        amountInCents: 60_000,
        source: { type: "MOVEMENT", movementId: dinner },
    });
    await create("/deudas-personales", {
        contactId,
        concept: "Laptop",
        amountInCents: 120_000,
        source: { type: "INSTALLMENT_PURCHASE", installmentPurchaseId: purchase },
    });
    await create("/deudas-personales", {
        contactId,
        concept: "Taxi",
        amountInCents: 30_000,
        source: { type: "CASH_LOAN", accountId: state.debit },
    });
});

void test("E2E por cobrar paso 2: resumen, ciclo en curso, ciclo cerrado y tablero con las cifras esperadas", async () => {
    const token = who("ana").token;
    const card = known(state.card, "card");
    const summary = await get(token, `/cuentas/${card}/resumen`);
    assert.equal(summary.status, 200);
    assert.deepEqual(
        pick(summary.body, ["balanceInCents", "installmentDebtInCents", "totalDebtInCents"]),
        [140_000, 200_000, 340_000],
    );
    assert.deepEqual(pick(summary.body, OWED), [180_000, 160_000]);
    const debit = await get(token, `/cuentas/${known(state.debit, "debit")}/resumen`);
    assert.deepEqual(pick(debit.body, OWED), [30_000, null]);

    const current = await get(token, `/cuentas/${card}/ciclos`);
    assert.equal(current.status, 200);
    assert.deepEqual(
        pick(current.body.totals as Json, [
            "chargesInCents",
            "projectedInCents",
            "cycleTotalInCents",
            "owedFromChargesInCents",
            "owedFromProjectedInCents",
            "owedToMeInCents",
            "ownShareInCents",
        ]),
        [140_000, 0, 140_000, 80_000, 0, 80_000, 60_000],
    );
    assert.deepEqual(current.body.projected, []);
    const next = await get(
        token,
        `/cuentas/${card}/ciclos?cutOffDate=${String((current.body.next as Json).cutOffDate)}`,
    );
    const installment = (next.body.projected as Json[]).find((item) => item.kind === "INSTALLMENT");
    assert.deepEqual(pick(installment ?? {}, ["installmentNumber", "owedToMeInCents"]), [2, 20_000]);

    const previous = String((current.body.previous as Json).cutOffDate);
    const closed = await get(token, `/cuentas/${card}/ciclos?cutOffDate=${previous}`);
    assert.equal((closed.body.cycle as Json).status, "CLOSED");
    assert.deepEqual(pick(closed.body.totals as Json, ["owedToMeInCents", "ownShareInCents"]), [0, null]);

    const board = await get(token, "/tablero");
    assert.equal(board.status, 200);
    const cards = (board.body.owes as Json).cards as Json[];
    assert.deepEqual(
        pick(cards[0], ["usedCreditInCents", "totalDebtInCents", ...OWED]),
        [140_000, 340_000, 180_000, 160_000],
    );
    const items = (board.body.accounts as Json).items as Json[];
    const byName = (name: string): Json => items.find((item) => item.name === name) ?? {};
    assert.deepEqual(pick(byName("Tarjeta Azul"), OWED), [180_000, 160_000]);
    assert.deepEqual(pick(byName("Nomina"), OWED), [30_000, null]);
});

void test("E2E por cobrar paso 3: un cobro parcial cambia las cifras y otro usuario no ve ni altera nada", async () => {
    const token = who("ana").token;
    const card = known(state.card, "card");
    const collected = await post(token, `/deudas-personales/${known(state.dinnerDebt, "debt")}/cobros`, {
        amountInCents: 20_000,
    });
    assert.equal(collected.status, 201, JSON.stringify(collected.body));
    const summary = await get(token, `/cuentas/${card}/resumen`);
    assert.deepEqual(pick(summary.body, OWED), [160_000, 180_000]);
    const totals = (await get(token, `/cuentas/${card}/ciclos`)).body.totals as Json;
    assert.deepEqual(
        pick(totals, ["owedFromChargesInCents", "owedToMeInCents", "ownShareInCents"]),
        [60_000, 60_000, 80_000],
    );

    const beto = who("beto").token;
    assert.equal((await get(beto, `/cuentas/${card}/resumen`)).status, 404);
    assert.equal((await get(beto, `/cuentas/${card}/ciclos`)).status, 404);
    const board = await get(beto, "/tablero");
    assert.deepEqual([(board.body.owes as Json).cards, (board.body.accounts as Json).items], [[], []]);
    assert.deepEqual(pick((await get(token, `/cuentas/${card}/resumen`)).body, OWED), [160_000, 180_000]);
});

void test("E2E por cobrar paso 4: las rutas estan documentadas en OpenAPI", () => {
    const paths = OPENAPI_OPERATIONS.map((operation) => operation.path);
    for (const path of ["/cuentas/{id}/resumen", "/cuentas/{id}/ciclos", "/tablero"])
        assert.ok(paths.includes(path), path);
});
