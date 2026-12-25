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
const state: { cardId?: string; purchaseId?: string; otherId?: string } = {};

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

const balanceOf = async (token: string): Promise<unknown> =>
    (await contracted(server.base, "GET", `${API}/accounts/${known(state.cardId, "card")}`, token)).body.balanceInCents;

void test("E2E compras paso 1: dos usuarios, una tarjeta y el alta con sus rechazos", async () => {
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
    const body = {
        accountId: state.cardId,
        description: "Laptop",
        totalAmountInCents: 12_000,
        totalInstallments: 12,
        monthlyPaymentInCents: 1_000,
    };
    const path = `${API}/compras-plazos`;
    assert.equal((await contracted(server.base, "POST", path, who("ana").token, {})).status, 400);
    assert.equal((await contracted(server.base, "POST", path, who("beto").token, body)).status, 422);
    const created = await contracted(server.base, "POST", path, who("ana").token, body);
    assert.equal(created.status, 201);
    assert.deepEqual([created.body.paidInstallments, created.body.remainingDebtInCents], [1, 11_000]);
    assert.equal(await balanceOf(who("ana").token), 1_000);
    assert.equal(created.body.status, "ACTIVE");
    assert.match(String(created.body.nextChargeDate), /^\d{4}-\d{2}-\d{2}$/);
    const reserved = (await contracted(server.base, "GET", `${API}/accounts/${state.cardId}`, who("ana").token)).body;
    assert.deepEqual([reserved.installmentReservedInCents, reserved.availableCreditInCents], [11_000, 88_000]);
    state.purchaseId = String(created.body.id);
});

void test("E2E compras paso 2: pagar no escribe y adelantar mueve la tarjeta y actualiza los contadores", async () => {
    const base = `${API}/compras-plazos/${known(state.purchaseId, "purchase")}`;
    const movements = await contracted(
        server.base,
        "GET",
        `${API}/accounts/${known(state.cardId, "card")}/movements`,
        who("ana").token,
    );
    const charged = (movements.body as unknown as { data: { amountInCents: number; description: string }[] }).data;
    assert.deepEqual(
        charged.map((row) => [row.amountInCents, row.description]),
        [[1_000, "Cargo de mensualidad 1/12: Laptop"]],
    );
    assert.equal(
        (await contracted(server.base, "POST", `${base}/pagar`, who("ana").token, {})).status,
        409,
        "la mensualidad ya esta cargada",
    );
    const advanced = await contracted(server.base, "POST", `${base}/adelantar`, who("ana").token, { count: 3 });
    assert.equal(advanced.status, 200);
    assert.equal(
        (advanced.body.movement as { description: string }).description,
        "Adelanto de 3 mensualidades: Laptop",
    );
    assert.equal(await balanceOf(who("ana").token), 4_000);
    assert.equal(
        (await contracted(server.base, "POST", `${base}/adelantar`, who("ana").token, { count: 99 })).status,
        409,
    );
    assert.equal(
        (await contracted(server.base, "POST", `${base}/adelantar`, who("ana").token, { count: 0 })).status,
        400,
    );
    assert.equal((await contracted(server.base, "POST", `${base}/pagar`, who("beto").token, {})).status, 404);
});

void test("E2E compras paso 3: la consulta y el listado muestran la deuda restante y respetan al dueno", async () => {
    const id = known(state.purchaseId, "purchase");
    const detail = await contracted(server.base, "GET", `${API}/compras-plazos/${id}`, who("ana").token);
    assert.equal(detail.status, 200);
    assert.deepEqual(
        [detail.body.paidInstallments, detail.body.advancedInstallments, detail.body.remainingDebtInCents],
        [1, 3, 8_000],
    );
    const listed = await contracted(
        server.base,
        "GET",
        `${API}/compras-plazos?cuenta=${known(state.cardId, "card")}&activa=true`,
        who("ana").token,
    );
    assert.equal(listed.body.total, 1);
    assert.equal((await contracted(server.base, "GET", `${API}/compras-plazos/${id}`, who("beto").token)).status, 404);
});

void test("E2E compras paso 4: cancelar por la ruta en espanol revierte lo pagado y un segundo intento da 409", async () => {
    const base = `${API}/compras-plazos/${known(state.purchaseId, "purchase")}`;
    const cancelled = await contracted(server.base, "POST", `${base}/cancelar`, who("ana").token, {});
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.active, false);
    assert.equal(await balanceOf(who("ana").token), 0);
    assert.equal(cancelled.body.status, "CANCELLED");
    const movements = await contracted(
        server.base,
        "GET",
        `${API}/accounts/${known(state.cardId, "card")}/movements`,
        who("ana").token,
    );
    const rows = (movements.body as unknown as { data: { type: string; amountInCents: number; description: string }[] })
        .data;
    assert.equal(rows.length, 3, "dos cargos conservados y un reembolso");
    assert.deepEqual(
        rows.filter((row) => row.type === "INCOME").map((row) => [row.amountInCents, row.description]),
        [[4_000, "Reembolso: Laptop"]],
    );
    assert.equal((await contracted(server.base, "POST", `${base}/cancelar`, who("ana").token, {})).status, 409);
});

void test("E2E compras paso 5: la ruta inglesa de cancelar sigue vigente", async () => {
    const created = await contracted(server.base, "POST", `${API}/compras-plazos`, who("ana").token, {
        accountId: known(state.cardId, "card"),
        description: "Telefono",
        totalAmountInCents: 2_000,
        totalInstallments: 2,
        monthlyPaymentInCents: 1_000,
    });
    assert.equal(created.status, 201);
    state.otherId = String(created.body.id);
    const cancelled = await contracted(
        server.base,
        "POST",
        `${API}/installment-purchases/${state.otherId}/cancel`,
        who("ana").token,
        {},
    );
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.active, false);
});

void test("E2E compras paso 6: el adelanto por monto aplica 2600 a 3000/10, rechaza el exceso y se reembolsa al cancelar", async () => {
    const ana = who("ana").token;
    const created = await contracted(server.base, "POST", `${API}/compras-plazos`, ana, {
        accountId: known(state.cardId, "card"),
        description: "Pantalla",
        totalAmountInCents: 3_000,
        totalInstallments: 10,
        monthlyPaymentInCents: 300,
    });
    assert.equal(created.status, 201);
    const base = `${API}/compras-plazos/${String(created.body.id)}`;
    const before = Number(await balanceOf(ana));

    assert.equal(
        (await contracted(server.base, "POST", `${base}/adelantar`, ana, { amountInCents: 2_701 })).status,
        409,
    );
    assert.equal(
        (await contracted(server.base, "POST", `${base}/adelantar`, who("beto").token, { amountInCents: 100 })).status,
        404,
    );
    assert.equal(
        (await contracted(server.base, "POST", `${base}/adelantar`, ana, { count: 1, amountInCents: 100 })).status,
        400,
    );

    const prepaid = await contracted(server.base, "POST", `${base}/adelantar`, ana, { amountInCents: 2_300 });
    assert.equal(prepaid.status, 200);
    const purchase = prepaid.body.purchase as Record<string, number>;
    assert.deepEqual(
        [
            purchase.advancedInstallments,
            purchase.partialPaidInCents,
            purchase.remainingDebtInCents,
            purchase.nextChargeAmountInCents,
        ],
        [7, 200, 400, 300],
    );
    assert.equal(await balanceOf(ana), before + 2_300);
    const card = (await contracted(server.base, "GET", `${API}/accounts/${known(state.cardId, "card")}`, ana)).body;
    assert.equal(card.installmentReservedInCents, 400);

    assert.equal((await contracted(server.base, "POST", `${base}/cancelar`, ana, {})).status, 200);
    // El reembolso incluye la primera mensualidad, cargada antes de tomar `before`.
    assert.equal(await balanceOf(ana), before - 300);
    const movements = await contracted(
        server.base,
        "GET",
        `${API}/accounts/${known(state.cardId, "card")}/movements?limit=100`,
        ana,
    );
    const rows = (movements.body as unknown as { data: { type: string; amountInCents: number; description: string }[] })
        .data;
    assert.deepEqual(
        rows
            .filter((row) => row.description.endsWith("Pantalla"))
            .map((row) => [row.description, row.amountInCents])
            .sort(),
        [
            ["Adelanto por monto: Pantalla", 2_300],
            ["Cargo de mensualidad 1/10: Pantalla", 300],
            ["Reembolso: Pantalla", 2_600],
        ],
    );
});

void test("E2E compras: cada paso corresponde a una operacion documentada", () => {
    const keys = new Set(OPENAPI_OPERATIONS.map((operation) => `${operation.method.toUpperCase()} ${operation.path}`));
    for (const key of [
        "POST /compras-plazos",
        "GET /compras-plazos",
        "GET /compras-plazos/{id}",
        "POST /compras-plazos/{id}/pagar",
        "POST /compras-plazos/{id}/adelantar",
        "POST /compras-plazos/{id}/cancelar",
        "POST /installment-purchases/{id}/cancel",
    ]) {
        assert.ok(keys.has(key), key);
    }
});
