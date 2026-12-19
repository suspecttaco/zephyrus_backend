import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fixedClockEnv } from "../support/e2e-clock.js";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";

const API = "/api/v1";
const MAZATLAN = "America/Mazatlan";
const CLOSING = "an installment of this purchase was already charged for the cycle that closes today";
const CYCLE = "the installment of the current cycle is already charged";

// 00:00 del 18 de diciembre de 2026 en Mazatlan (UTC-7): el reloj del servidor arranca aqui y sigue corriendo.
const CUT_OFF_MIDNIGHT = new Date("2026-12-18T07:00:00.000Z");

let server: RealServer;

interface Person {
    id: string;
    email: string;
    token: string;
}

type Json = Record<string, unknown>;

const run = randomUUID().slice(0, 8);
const people: { ana?: Person; beto?: Person } = {};
const state: { cardId?: string; debitId?: string; purchaseId?: string } = {};

function who(name: keyof typeof people): Person {
    const person = people[name];
    assert.ok(person, `${name} must be registered by an earlier step`);
    return person;
}

function known(value: string | undefined, label: string): string {
    assert.ok(value, `${label} must exist`);
    return value;
}

async function boot(now: Date): Promise<void> {
    await server.stop();
    await dropQueueKeys(server.queuePrefix);
    server = await startRealServer(fixedClockEnv(now));
    for (const person of Object.values(people)) {
        const login = await contracted(server.base, "POST", `${API}/auth/login`, undefined, {
            email: person.email,
            password: PASSWORD,
        });
        assert.equal(login.status, 200);
        person.token = String(login.body.accessToken);
    }
}

before(async () => {
    await prepareDatabase();
    server = await startRealServer(fixedClockEnv(CUT_OFF_MIDNIGHT));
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
    return { id: (created.body.user as { id: string }).id, email, token: String(login.body.accessToken) };
}

const call = (person: Person | undefined, method: string, path: string, body?: unknown) =>
    contracted(server.base, method, `${API}${path}`, person?.token, body);

const purchasePath = (tail: string): string => `/compras-plazos/${known(state.purchaseId, "purchase")}${tail}`;
const cardPath = (tail: string): string => `/cuentas/${known(state.cardId, "card")}${tail}`;
const detailsOf = (body: Json): Json[] => (body.error as Json).details as Json[];

void test("E2E corte paso 1: ana en Mazatlan con tarjeta de corte 18 NEXT compra a plazos el dia del corte", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    const zone = await call(who("ana"), "PATCH", `/usuarios/${who("ana").id}/preferencias`, { timeZone: MAZATLAN });
    assert.equal(zone.status, 200);
    const card = await call(who("ana"), "POST", "/accounts", {
        name: "Tarjeta e2e",
        type: "CREDIT",
        creditLimitInCents: 100_000,
        cutOffDay: 18,
        cutOffDayPurchaseCycle: "NEXT",
        paymentDueDays: 20,
    });
    assert.equal(card.status, 201);
    state.cardId = String(card.body.id);
    const debit = await call(who("ana"), "POST", "/accounts", { name: "Nomina", type: "DEBIT" });
    assert.equal(debit.status, 201);
    state.debitId = String(debit.body.id);
    const funds = await call(who("ana"), "POST", `/accounts/${state.debitId}/movements`, {
        type: "INCOME",
        amountInCents: 50_000,
        description: "fondos",
    });
    assert.equal(funds.status, 201);

    const created = await call(who("ana"), "POST", "/compras-plazos", {
        accountId: state.cardId,
        description: "Laptop",
        totalAmountInCents: 6_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 1_000,
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.nextChargeDate, "2027-01-18");
    state.purchaseId = String(created.body.id);
    const summary = (await call(who("ana"), "GET", cardPath("/resumen"))).body;
    assert.deepEqual([summary.balanceInCents, summary.installmentDebtInCents], [0, 6_000]);
});

void test("E2E corte paso 2: pagar la mensualidad el dia del corte es 200, sube la deuda cargada y el pago de tarjeta la ve", async () => {
    const paid = await call(who("ana"), "POST", purchasePath("/pagar"), {});
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    const purchase = paid.body.purchase as Json;
    assert.deepEqual(
        [purchase.paidInstallments, purchase.advancedInstallments, purchase.nextChargeDate],
        [1, 0, "2027-02-18"],
    );
    const summary = (await call(who("ana"), "GET", cardPath("/resumen"))).body;
    assert.deepEqual(
        [summary.balanceInCents, summary.installmentDebtInCents, summary.totalDebtInCents],
        [1_000, 5_000, 6_000],
    );
    const payment = await call(who("ana"), "POST", cardPath("/pagos"), {
        sourceAccountId: state.debitId,
        amountInCents: 1_000,
    });
    assert.equal(payment.status, 201, JSON.stringify(payment.body));
    assert.equal((payment.body.card as Json).balanceInCents, 0);
});

void test("E2E corte paso 3: el segundo pago del dia es 409 con motivo, el ajeno 404 y el anonimo 401", async () => {
    const again = await call(who("ana"), "POST", purchasePath("/pagar"), {});
    assert.equal(again.status, 409);
    assert.deepEqual(detailsOf(again.body), [{ field: "installmentPurchase", message: CLOSING }]);
    assert.equal((await call(who("beto"), "POST", purchasePath("/pagar"), {})).status, 404);
    assert.equal((await call(undefined, "POST", purchasePath("/pagar"), {})).status, 401);
    const stored = (await call(who("ana"), "GET", purchasePath(""))).body;
    assert.deepEqual([stored.paidInstallments, stored.nextChargeDate], [1, "2027-02-18"]);
});

void test("E2E corte paso 4: el ciclo del 18 dic cuenta la mensualidad como cargo y el del 18 ene ya no la proyecta", async () => {
    const closed = (await call(who("ana"), "GET", cardPath("/ciclos?cutOffDate=2026-12-18"))).body;
    assert.equal((closed.cycle as Json).status, "CLOSED");
    assert.equal((closed.totals as Json).chargesInCents, 1_000);
    const current = (await call(who("ana"), "GET", cardPath("/ciclos?cutOffDate=2027-01-18"))).body;
    assert.equal((current.totals as Json).projectedInCents, 0);
});

void test("E2E corte paso 5: al dia siguiente el pago es 409 de ciclo y el 19 de enero vuelve a ser 200 sin doble cargo", async () => {
    await boot(new Date("2026-12-19T07:00:00.000Z"));
    const next = await call(who("ana"), "POST", purchasePath("/pagar"), {});
    assert.equal(next.status, 409);
    assert.deepEqual(detailsOf(next.body), [{ field: "installmentPurchase", message: CYCLE }]);

    await boot(new Date("2027-01-18T07:00:00.000Z"));
    const closing = await call(who("ana"), "POST", purchasePath("/pagar"), {});
    assert.equal(closing.status, 409);
    assert.deepEqual(detailsOf(closing.body), [{ field: "installmentPurchase", message: CLOSING }]);

    await boot(new Date("2027-01-19T07:00:00.000Z"));
    const second = await call(who("ana"), "POST", purchasePath("/pagar"), {});
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.deepEqual(
        [(second.body.purchase as Json).paidInstallments, (second.body.purchase as Json).nextChargeDate],
        [2, "2027-03-18"],
    );
    const stored = (await call(who("ana"), "GET", purchasePath(""))).body;
    assert.equal(stored.remainingInstallments, 4);
});
