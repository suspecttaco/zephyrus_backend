import { test } from "node:test";
import assert from "node:assert/strict";
import { withHouseholdDebtWorld } from "./support/household-debt-http.js";
import type { HouseholdDebtWorld } from "./support/household-debt-http.js";

const sorted = (replies: { status: number }[]): number[] => replies.map((reply) => reply.status).sort();

function onExpense(w: HouseholdDebtWorld, debtorId: string, amountInCents: number, expenseId: string) {
    return {
        groupId: w.group.id,
        debtorId,
        concept: "x",
        amountInCents,
        source: { type: "EXPENSE", expenseId },
    };
}

void test("R15: dos cobros que exceden el saldo: un 201 y un 409, sin pasar de lo adeudado", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const id = String((await w.debt()).id);
        const replies = await Promise.all([w.collect(w.beto, id, 2_000), w.collect(w.beto, id, 2_000)]);
        assert.deepEqual(sorted(replies), [201, 409]);
        assert.equal((await w.get(w.beto, id)).body.collectedInCents, 2_000);
        assert.equal((await w.nets()).get(w.beto.user.id), 1_000);
    });
});

void test("R15: cobro y anulacion simultaneos: un exito y un 409, nunca anulada con cobros", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const id = String((await w.debt()).id);
        const [collected, cancelled] = await Promise.all([w.collect(w.beto, id, 500), w.cancel(w.beto, id)]);
        assert.equal([collected.status, cancelled.status].filter((status) => status === 409).length, 1);
        const final = (await w.get(w.beto, id)).body;
        if (final.status === "CANCELLED") {
            assert.equal(final.collectedInCents, 0);
            assert.equal((await w.nets()).get(w.beto.user.id) ?? 0, 0);
        } else {
            assert.equal(final.collectedInCents, 500);
            assert.equal((await w.nets()).get(w.beto.user.id), 2_500);
        }
    });
});

void test("R15: disputa y cobro simultaneos terminan sin 5xx y con el saldo cruzado coherente", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const id = String((await w.debt()).id);
        const [collected, disputed] = await Promise.all([w.collect(w.beto, id, 500), w.dispute(w.carla, id)]);
        assert.ok(collected.status < 500 && disputed.status < 500);
        const final = (await w.get(w.beto, id)).body;
        const owed = 3_000 - Number(final.collectedInCents);
        assert.equal((await w.nets()).get(w.beto.user.id), owed);
        if (collected.status === 409) assert.equal(final.collectedInCents, 0);
    });
});

void test("R15: anulacion directa y resolucion CANCEL simultaneas: una sola anula y el saldo vuelve a cero", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const id = String((await w.debt()).id);
        await w.dispute(w.carla, id);
        const replies = await Promise.all([w.cancel(w.beto, id), w.resolve(w.beto, id, "CANCEL")]);
        assert.deepEqual(sorted(replies), [200, 409]);
        assert.equal((await w.nets()).get(w.beto.user.id) ?? 0, 0);
    });
});

void test("R15: dos altas que exceden la capacidad del gasto: un 201 y un 409", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const expense = await w.app.seedExpense({ group: w.group, paidBy: w.beto.user, amountInCents: 1_000 });
        const replies = await Promise.all([
            w.create(w.beto, onExpense(w, w.carla.user.id, 600, expense.id)),
            w.create(w.beto, onExpense(w, w.dora.user.id, 600, expense.id)),
        ]);
        assert.deepEqual(sorted(replies), [201, 409]);
        assert.equal((await w.list(w.beto)).body.total, 1);
    });
});

void test("R15: dos altas del mismo deudor sobre el mismo gasto: un 201 y un 409", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const expense = await w.app.seedExpense({ group: w.group, paidBy: w.beto.user, amountInCents: 1_000 });
        const body = onExpense(w, w.carla.user.id, 100, expense.id);
        assert.deepEqual(sorted(await Promise.all([w.create(w.beto, body), w.create(w.beto, body)])), [201, 409]);
        assert.equal((await w.nets()).get(w.beto.user.id), 100);
    });
});

void test("R15: borrar el gasto y crear una deuda sobre el simultaneamente no deja una deuda sin gasto", async () => {
    await withHouseholdDebtWorld(async (w, app) => {
        const expense = await w.app.seedExpense({ group: w.group, paidBy: w.beto.user, amountInCents: 1_000 });
        const [created, deleted] = await Promise.all([
            w.create(w.beto, onExpense(w, w.carla.user.id, 100, expense.id)),
            app.call("DELETE", `/api/v1/gastos/${expense.id}`, w.beto),
        ]);
        assert.ok(created.status < 500 && deleted.status < 500);
        const stored = await app.call("GET", `/api/v1/gastos/${expense.id}`, w.beto);
        if (created.status === 201) {
            assert.equal(deleted.status, 409);
            assert.equal(stored.status, 200);
        } else {
            assert.equal(deleted.status, 204);
            assert.equal((await w.list(w.beto)).body.total, 0);
        }
    });
});

void test("R16: la misma Idempotency-Key en paralelo produce un solo efecto en alta y en cobro", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const headers = { "Idempotency-Key": "paralela-1234567" };
        const created = await Promise.all([
            w.create(w.beto, w.newExpenseBody(), headers),
            w.create(w.beto, w.newExpenseBody(), headers),
            w.create(w.beto, w.newExpenseBody(), headers),
        ]);
        assert.deepEqual(sorted(created), [200, 200, 201]);
        assert.equal((await w.list(w.beto)).body.total, 1);
        assert.equal((await w.nets()).get(w.beto.user.id), 3_000);

        const id = String(created.find((reply) => reply.status === 201)?.body.id);
        const key = { "Idempotency-Key": "paralela-cobro-1" };
        const collected = await Promise.all([w.collect(w.beto, id, 1_000, key), w.collect(w.beto, id, 1_000, key)]);
        assert.deepEqual(sorted(collected), [200, 201]);
        assert.equal((await w.collections(w.beto, id)).body.total, 1);
        assert.equal((await w.nets()).get(w.beto.user.id), 2_000);
    });
});
