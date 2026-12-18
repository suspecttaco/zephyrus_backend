import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { todayIn } from "../../src/application/business-date.js";
import { addDays, civilToIso } from "../../src/domain/civil-date.js";
import { OPENAPI_OPERATIONS } from "../../src/presentation/openapi/openapi.js";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";
import { DEFAULT_TIME_ZONE } from "../../src/domain/time-zone-catalog.js";

const API = "/api/v1";
const RECURRING = `${API}/pagos-recurrentes`;

let server: RealServer;

interface Person {
    token: string;
}

const run = randomUUID().slice(0, 8);
const people: { ana?: Person; beto?: Person } = {};
const state: { debit?: string; card?: string; payment?: string; movement?: string } = {};

// El servidor real usa el reloj real: el pago semanal cae el dia de la semana de hoy para que hoy sea su ocurrencia.
const today = todayIn(new Date(), DEFAULT_TIME_ZONE);
const todayIso = civilToIso(today);
const isoWeekday = ((new Date(`${todayIso}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
const settlesOn = civilToIso(addDays(today, 3));
const horizon = civilToIso(addDays(today, 8));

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

const call = (token: string | undefined, method: string, path: string, body?: unknown) =>
    contracted(server.base, method, path, token, body);

async function register(name: string): Promise<Person> {
    const email = `${name}-${run}@example.test`;
    const created = await call(undefined, "POST", `${API}/auth/register`, { email, password: PASSWORD, name });
    assert.equal(created.status, 201);
    const login = await call(undefined, "POST", `${API}/auth/login`, { email, password: PASSWORD });
    assert.equal(login.status, 200);
    return { token: String(login.body.accessToken) };
}

void test("E2E pagos recurrentes paso 1: cuentas y alta de un pago semanal en una tarjeta con corte", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    const token = who("ana");
    state.debit = String((await call(token, "POST", `${API}/accounts`, { name: "Debito", type: "DEBIT" })).body.id);
    assert.equal(
        (
            await call(token, "POST", `${API}/accounts/${state.debit}/movements`, {
                type: "INCOME",
                amountInCents: 50_000,
                description: "Saldo",
            })
        ).status,
        201,
    );
    state.card = String(
        (
            await call(token, "POST", `${API}/accounts`, {
                name: "Visa",
                type: "CREDIT",
                creditLimitInCents: 500_000,
                cutOffDay: 15,
                paymentDueDays: 20,
            })
        ).body.id,
    );
    const created = await call(token, "POST", RECURRING, {
        name: "Internet",
        amountInCents: 59_900,
        frequency: "WEEKLY",
        payDay: isoWeekday,
        startDate: todayIso,
        accountId: state.card,
        category: "UTILITIES",
        processingDays: 3,
    });
    assert.equal(created.status, 201);
    state.payment = String(created.body.id);
    assert.equal(created.body.nextDueDate, todayIso);
    assert.equal((await call(token, "GET", `${API}/accounts/${known(state.card, "card")}`)).body.balanceInCents, 0);
});

void test("E2E pagos recurrentes paso 2: el calendario, la confirmacion en proceso y el doble 409", async () => {
    const token = who("ana");
    const calendar = await call(token, "GET", `${RECURRING}/ocurrencias?from=${todayIso}&to=${horizon}`);
    assert.equal(calendar.status, 200);
    const first = (calendar.body.data as Record<string, unknown>[])[0];
    assert.deepEqual([first.date, first.status, first.movementId], [todayIso, "UPCOMING", null]);

    const confirmed = await call(token, "POST", `${RECURRING}/${known(state.payment, "payment")}/confirmaciones`, {
        occurrenceDate: todayIso,
    });
    assert.equal(confirmed.status, 201);
    const posting = confirmed.body.posting as Record<string, unknown>;
    assert.deepEqual([posting.status, posting.paidDate, posting.postedDate], ["IN_PROCESS", todayIso, settlesOn]);
    const statement = posting.statement as Record<string, unknown>;
    assert.equal(statement.shiftedToNextCycle, String(statement.cutOffDate) > String(statement.paidDateCutOffDate));
    assert.deepEqual(confirmed.body.account, {
        accountId: state.card,
        balanceInCents: 59_900,
        availableCreditInCents: 500_000 - 59_900,
    });
    const movement = confirmed.body.movement as Record<string, unknown>;
    state.movement = String(movement.id);
    assert.deepEqual([movement.recurringPaymentId, movement.occurrenceDate], [state.payment, todayIso]);

    const again = await call(token, "POST", `${RECURRING}/${known(state.payment, "payment")}/confirmaciones`, {
        occurrenceDate: todayIso,
    });
    assert.equal(again.status, 409);
    assert.equal(
        (await call(token, "GET", `${API}/accounts/${known(state.card, "card")}`)).body.balanceInCents,
        59_900,
    );
    const detail = await call(token, "GET", `${RECURRING}/${known(state.payment, "payment")}`);
    assert.equal(detail.body.nextDueDate, civilToIso(addDays(today, 7)));
});

void test("E2E pagos recurrentes paso 3: corregir la fecha de asiento por PUT del movimiento lo deja asentado", async () => {
    const token = who("ana");
    const url = `${API}/accounts/${known(state.card, "card")}/movements/${known(state.movement, "movement")}`;
    const current = await call(token, "GET", url);
    assert.equal(current.body.postedDate, settlesOn);
    const fixed = await call(token, "PUT", url, {
        accountId: state.card,
        type: "EXPENSE",
        amountInCents: 59_900,
        description: "Internet",
        category: "UTILITIES",
        date: current.body.date,
    });
    assert.equal(fixed.status, 200);
    assert.equal(fixed.body.postedDate, null);
    assert.equal(fixed.body.recurringPaymentId, state.payment);
    const calendar = await call(token, "GET", `${RECURRING}/ocurrencias?from=${todayIso}&to=${horizon}`);
    const first = (calendar.body.data as Record<string, unknown>[])[0];
    assert.equal(first.status, "CONFIRMED");
    assert.equal((first.posting as Record<string, unknown>).status, "POSTED");
});

void test("E2E pagos recurrentes paso 4: borrar el movimiento reabre la ocurrencia y la baja conserva el historial", async () => {
    const token = who("ana");
    const url = `${API}/accounts/${known(state.card, "card")}/movements/${known(state.movement, "movement")}`;
    assert.equal((await call(token, "DELETE", url)).status, 204);
    assert.equal(
        (await call(token, "GET", `${RECURRING}/${known(state.payment, "payment")}`)).body.nextDueDate,
        todayIso,
    );
    const reconfirmed = await call(token, "POST", `${RECURRING}/${known(state.payment, "payment")}/confirmaciones`, {
        occurrenceDate: todayIso,
        postedDate: null,
    });
    assert.equal(reconfirmed.status, 201);
    assert.equal((reconfirmed.body.posting as Record<string, unknown>).status, "POSTED");
    assert.equal((await call(token, "DELETE", `${RECURRING}/${known(state.payment, "payment")}`)).status, 204);
    assert.equal((await call(token, "GET", `${RECURRING}/${known(state.payment, "payment")}`)).status, 404);
    const kept = await call(token, "GET", `${API}/accounts/${known(state.card, "card")}/movements`);
    const movements = kept.body.data as Record<string, unknown>[];
    assert.equal(movements.length, 1);
    assert.deepEqual([movements[0].recurringPaymentId, movements[0].occurrenceDate], [null, null]);
});

void test("E2E pagos recurrentes paso 5: el ajeno y el anonimo no ven ni tocan", async () => {
    const token = who("ana");
    const created = await call(token, "POST", RECURRING, {
        name: "Gimnasio",
        amountInCents: 30_000,
        frequency: "MONTHLY",
        payDay: 5,
        accountId: state.debit,
    });
    const one = `${RECURRING}/${String(created.body.id)}`;
    const beto = who("beto");
    assert.equal((await call(beto, "GET", one)).status, 404);
    assert.equal((await call(beto, "DELETE", one)).status, 404);
    assert.equal((await call(beto, "POST", `${one}/confirmaciones`, { occurrenceDate: todayIso })).status, 404);
    assert.equal((await call(beto, "GET", RECURRING)).body.total, 0);
    assert.equal((await call(undefined, "GET", one)).status, 401);
    assert.equal((await call(token, "GET", `${RECURRING}/no-es-uuid`)).status, 404);
});

void test("E2E pagos recurrentes: las siete rutas estan documentadas", () => {
    const documented = OPENAPI_OPERATIONS.filter((operation) => operation.path.startsWith("/pagos-recurrentes"));
    assert.equal(documented.length, 7);
});
