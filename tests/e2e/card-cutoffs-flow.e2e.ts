import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cardCutOffJobId } from "../../src/application/card-cutoff-job.js";
import { todayIn } from "../../src/application/business-date.js";
import { addDays, civilToIso } from "../../src/domain/civil-date.js";
import { OPENAPI_OPERATIONS } from "../../src/presentation/openapi/openapi.js";
import {
    contracted,
    dropQueueKeys,
    prepareDatabase,
    startRealServer,
    until,
    untilJobCompleted,
} from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";
import { DEFAULT_TIME_ZONE } from "../../src/domain/time-zone-catalog.js";

const API = "/api/v1";
const DAY_MS = 86_400_000;

let server: RealServer;

interface Person {
    id: string;
    token: string;
}

const run = randomUUID().slice(0, 8);
const people: { ana?: Person; beto?: Person } = {};
const state: { cardId?: string; cleanId?: string; expectedDate?: string; dueDate?: string } = {};
const PAYMENT_DUE_DAYS = 20;

function who(name: keyof typeof people): Person {
    const person = people[name];
    assert.ok(person, `${name} must be registered by an earlier step`);
    return person;
}

function known(value: string | undefined, label: string): string {
    assert.ok(value, `${label} must exist`);
    return value;
}

// Cada segundo el worker embebido barre las tarjetas: el aviso aparece sin esperar la hora por defecto.
before(async () => {
    await prepareDatabase();
    server = await startRealServer({ NOTIFICATIONS_CUTOFF_SCAN_INTERVAL_MS: "1000" });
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

const cutoffs = (token: string | undefined, query = "") =>
    contracted(server.base, "GET", `${API}/cuentas/cortes${query}`, token);

const reminders = (token: string) =>
    contracted(server.base, "GET", `${API}/notificaciones?tipo=CARD_CUTOFF_REMINDER`, token);

void test("E2E cortes paso 1: dos tarjetas con corte en dos dias y el listado con su fecha", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    const target = todayIn(new Date(Date.now() + 2 * DAY_MS), DEFAULT_TIME_ZONE);
    state.expectedDate = civilToIso(target);
    state.dueDate = civilToIso(addDays(target, PAYMENT_DUE_DAYS));
    const createCard = async (name: string, cutOffDay: number, paymentDueDays?: number) => {
        const card = await contracted(server.base, "POST", `${API}/cuentas`, who("ana").token, {
            name,
            type: "CREDIT",
            creditLimitInCents: 500_000,
            cutOffDay,
            ...(paymentDueDays === undefined ? {} : { paymentDueDays }),
        });
        assert.equal(card.status, 201);
        assert.equal(card.body.paymentDueDays, paymentDueDays ?? null);
        return String(card.body.id);
    };
    state.cleanId = await createCard("Sin deuda", target.day);
    state.cardId = await createCard("Visa e2e", target.day, PAYMENT_DUE_DAYS);
    const cutoffJob = cardCutOffJobId(state.cardId, state.expectedDate);
    await untilJobCompleted(server.queuePrefix, cutoffJob, "barrido de corte anterior al gasto");
    const spend = await contracted(
        server.base,
        "POST",
        `${API}/cuentas/${state.cardId}/movimientos`,
        who("ana").token,
        {
            type: "EXPENSE",
            amountInCents: 12_500,
            category: "GROCERIES",
            description: "compra",
        },
    );
    assert.equal(spend.status, 201);

    const list = await cutoffs(who("ana").token);
    assert.equal(list.status, 200);
    const rows = list.body as unknown as Record<string, unknown>[];
    assert.deepEqual(
        rows.map((row) => row.nextCutOffDate),
        [state.expectedDate, state.expectedDate],
    );
    assert.deepEqual(
        rows.map((row) => row.daysUntilCutOff),
        [2, 2],
    );
    assert.deepEqual((await cutoffs(who("ana").token, "?dias=1")).body, []);
    assert.equal((await cutoffs(who("ana").token, "?dias=2")).status, 200);
    assert.deepEqual((await cutoffs(who("beto").token)).body, []);
});

void test("E2E cortes paso 2: el worker avisa una vez a la bandeja del dueno y solo de la tarjeta con deuda", async () => {
    const found = await until(async () => {
        const reply = await reminders(who("ana").token);
        const data = reply.body.data as Record<string, unknown>[];
        return data.length > 0 ? data : undefined;
    }, "aviso de corte en la bandeja");
    assert.equal(found.length, 1);
    const [notification] = found;
    assert.deepEqual(
        [notification.type, notification.accountId, notification.cutOffDate, notification.amountInCents],
        ["CARD_CUTOFF_REMINDER", state.cardId, state.expectedDate, 12_500],
    );
    assert.deepEqual(
        [notification.settlementId, notification.groupId, notification.actorUserId, notification.read],
        [null, null, null, false],
    );
    const [year, month, day] = known(state.dueDate, "dueDate").split("-");
    assert.match(
        String(notification.message),
        /^Tu tarjeta Visa e2e corta el \d{2}\/\d{2}\/\d{4} \(en 2 días\)\. Después del corte tendrás 20 días para pagar, hasta el \d{2}\/\d{2}\/\d{4}\. Saldo usado: \$125\.00\./,
    );
    assert.ok(String(notification.message).includes(`hasta el ${day}/${month}/${year}.`));
    await new Promise<void>((resolve) => setTimeout(resolve, 2500));
    assert.equal(((await reminders(who("ana").token)).body.data as unknown[]).length, 1);
    assert.deepEqual((await reminders(who("beto").token)).body.data, []);
});

void test("E2E cortes paso 3: cuenta en el contador, marca leida y resumen con la fecha", async () => {
    const count = await contracted(server.base, "GET", `${API}/notificaciones/no-leidas`, who("ana").token);
    assert.equal(count.body.unreadCount, 1);
    const list = (await reminders(who("ana").token)).body.data as Record<string, unknown>[];
    const read = await contracted(
        server.base,
        "PATCH",
        `${API}/notificaciones/${String(list[0].id)}/leida`,
        who("ana").token,
        {},
    );
    assert.equal(read.status, 200);
    assert.equal(
        (await contracted(server.base, "GET", `${API}/notificaciones/no-leidas`, who("ana").token)).body.unreadCount,
        0,
    );
    const summary = await contracted(
        server.base,
        "GET",
        `${API}/cuentas/${known(state.cardId, "card")}/resumen`,
        who("ana").token,
    );
    assert.deepEqual([summary.body.nextCutOffDate, summary.body.daysUntilCutOff], [state.expectedDate, 2]);
    assert.deepEqual(
        [summary.body.paymentDueDays, summary.body.nextPaymentDueDate, summary.body.daysUntilPaymentDue],
        [PAYMENT_DUE_DAYS, state.dueDate, null],
    );
    const row = ((await cutoffs(who("ana").token)).body as unknown as Record<string, unknown>[]).find(
        (candidate) => candidate.accountId === state.cardId,
    );
    assert.deepEqual(
        [row?.paymentDueDays, row?.nextPaymentDueDate, row?.currentPaymentDueDate],
        [PAYMENT_DUE_DAYS, state.dueDate, null],
    );
    assert.equal(
        (
            await contracted(
                server.base,
                "GET",
                `${API}/cuentas/${known(state.cleanId, "clean")}/resumen`,
                who("beto").token,
            )
        ).status,
        404,
    );
});

void test("E2E cortes paso 4: 400, 401 y 405 de la ruta", async () => {
    assert.equal((await cutoffs(who("ana").token, "?dias=-1")).status, 400);
    assert.equal((await cutoffs(who("ana").token, "?x=1")).status, 400);
    assert.equal((await cutoffs(undefined)).status, 401);
    assert.equal((await contracted(server.base, "POST", `${API}/cuentas/cortes`, who("ana").token, {})).status, 405);
});

void test("E2E cortes: la ruta esta documentada", () => {
    assert.ok(
        OPENAPI_OPERATIONS.some((operation) => operation.method === "get" && operation.path === "/cuentas/cortes"),
    );
});
