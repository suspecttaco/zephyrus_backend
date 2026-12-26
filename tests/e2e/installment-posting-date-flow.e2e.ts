import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fixedClockEnv } from "../support/e2e-clock.js";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";

const API = "/api/v1";
const NOW = new Date("2026-12-25T18:00:00.000Z");

type Json = Record<string, unknown>;

let server: RealServer;
let token = "";
const run = randomUUID().slice(0, 8);
const state: { cardId?: string; purchaseId?: string } = {};

before(async () => {
    await prepareDatabase();
    server = await startRealServer(fixedClockEnv(NOW));
});

after(async () => {
    await server.stop();
    await dropQueueKeys(server.queuePrefix);
});

const call = (method: string, path: string, body?: unknown) =>
    contracted(server.base, method, `${API}${path}`, token === "" ? undefined : token, body);

const known = (value: string | undefined): string => {
    assert.ok(value, "an earlier step must have created it");
    return value;
};

const purchaseBody = (postedDate: string) => ({
    accountId: known(state.cardId),
    description: "Laptop",
    totalAmountInCents: 6_000,
    totalInstallments: 6,
    monthlyPaymentInCents: 1_000,
    postedDate,
});

async function card(): Promise<number[]> {
    const reply = await call("GET", `/accounts/${known(state.cardId)}`);
    return [reply.body.balanceInCents as number, reply.body.installmentReservedInCents as number];
}

void test("E2E asiento paso 1: avisa antes de registrar y el alta carga las mensualidades vencidas", async () => {
    const email = `ana-${run}@example.test`;
    assert.equal((await call("POST", "/auth/register", { email, password: PASSWORD, name: "ana" })).status, 201);
    token = String((await call("POST", "/auth/login", { email, password: PASSWORD })).body.accessToken);
    const created = await call("POST", "/accounts", {
        name: "Tarjeta",
        type: "CREDIT",
        creditLimitInCents: 1_000_000,
        cutOffDay: 18,
    });
    assert.equal(created.status, 201);
    state.cardId = String(created.body.id);

    const preview = await call("POST", "/compras-plazos/simular", purchaseBody("2026-12-10"));
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.body.warnings, ["CLOSED_STATEMENT_CHANGED"]);
    assert.deepEqual(await card(), [0, 0]);

    const purchase = await call("POST", "/compras-plazos", purchaseBody("2026-12-10"));
    assert.equal(purchase.status, 201);
    assert.equal(purchase.body.paidInstallments, 2);
    assert.equal(purchase.body.postedDate, "2026-12-10");
    state.purchaseId = String(purchase.body.id);
    assert.deepEqual(await card(), [2_000, 4_000]);
});

void test("E2E asiento paso 2: simular, corregir y repetir conserva saldo mas reserva sin duplicados", async () => {
    const path = `/compras-plazos/${known(state.purchaseId)}/fecha-asiento`;
    const simulated = await call("POST", `${path}/simular`, { postedDate: "2026-12-20" });
    assert.equal(simulated.status, 200);
    assert.deepEqual(await card(), [2_000, 4_000]);

    const changed = await call("PUT", path, { postedDate: "2026-12-20" });
    assert.equal(changed.status, 200);
    assert.deepEqual(changed.body, simulated.body);
    assert.deepEqual(await card(), [1_000, 5_000]);

    const repeated = await call("PUT", path, { postedDate: "2026-12-20" });
    assert.deepEqual((repeated.body.changes as Json).removed, []);
    const movements = await call("GET", `/accounts/${known(state.cardId)}/movements?limit=100`);
    assert.deepEqual(
        (movements.body.data as Json[]).map((movement) => String(movement.date).slice(0, 10)),
        ["2026-12-20"],
    );

    assert.equal((await call("PUT", path, { postedDate: "2027-01-25" })).status, 400);
});
