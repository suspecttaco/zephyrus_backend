import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { errorCode, rows } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { withCardPaymentWorld } from "./support/card-payment-http.js";

const PAYMENT_KEYS = ["amountInCents", "createdAt", "date", "description", "id", "sourceAccountId"];

void test("R7: lista paginada con forma exacta, orden por fecha desc y total", async () => {
    await withCardPaymentWorld(async (world) => {
        const card = await world.card(world.ana, 100_000);
        const debit = await world.debit();
        const ids: string[] = [];
        for (const [amount, date] of [
            [100, "2026-11-01T10:00:00Z"],
            [300, "2026-11-01T10:00:00Z"],
            [200, "2026-11-05T10:00:00Z"],
        ] as const) {
            const reply = await world.pay(world.ana, card.id, {
                sourceAccountId: debit.id,
                amountInCents: amount,
                date,
            });
            assert.equal(reply.status, 201);
            ids.push((reply.body.payment as Body).id as string);
        }

        const reply = await world.payments(world.ana, card.id);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual([reply.body.page, reply.body.limit, reply.body.total], [1, 20, 3]);
        assert.deepEqual(
            rows(reply.body).map((row) => row.id),
            [ids[2], ids[1], ids[0]],
        );
        assert.deepEqual(Object.keys(rows(reply.body)[0]).sort(), PAYMENT_KEYS);
        assert.deepEqual([rows(reply.body)[0].sourceAccountId, rows(reply.body)[0].amountInCents], [debit.id, 200]);

        const second = await world.payments(world.ana, card.id, "page=2&limit=2&sortBy=amountInCents&order=asc");
        assert.deepEqual(
            rows(second.body).map((row) => row.amountInCents),
            [300],
        );
        assert.equal(second.body.total, 3);
        const ranged = await world.payments(
            world.ana,
            card.id,
            "from=2026-11-01T00:00:00Z&to=2026-11-05T10:00:00Z&order=asc",
        );
        assert.deepEqual(
            rows(ranged.body).map((row) => row.id),
            [ids[0], ids[1]],
        );
    });
});

void test("R7: incluye transferencias anteriores por /movimientos, excluye gastos y pagos de otra tarjeta", async () => {
    await withCardPaymentWorld(async (world) => {
        const card = await world.card(world.ana, 100_000);
        const other = await world.card(world.ana, 100_000);
        const debit = await world.debit();
        const legacy = await world.app.call("POST", `/api/v1/cuentas/${debit.id}/movimientos`, world.ana, {
            type: "TRANSFER",
            amountInCents: 700,
            description: "viejo",
            destinationAccountId: card.id,
        });
        assert.equal(legacy.status, 201);
        await world.pay(world.ana, other.id, { sourceAccountId: debit.id, amountInCents: 900 });
        await world.app.call("POST", `/api/v1/cuentas/${card.id}/movimientos`, world.ana, {
            type: "EXPENSE",
            amountInCents: 50,
            category: "GROCERIES",
            description: "gasto",
        });

        const reply = await world.payments(world.ana, card.id);
        assert.deepEqual(
            rows(reply.body).map((row) => row.amountInCents),
            [700],
        );
        const none = await world.payments(world.ana, other.id, "page=5");
        assert.deepEqual([none.status, rows(none.body), none.body.total], [200, [], 1]);
        const empty = await world.payments(world.ana, (await world.card(world.ana, 0)).id);
        assert.deepEqual([empty.status, rows(empty.body), empty.body.total], [200, [], 0]);
    });
});

void test("R7: consulta desconocida o invalida 400/422, cuenta no CREDIT 409 y tarjeta ajena 404", async () => {
    await withCardPaymentWorld(async (world) => {
        const card = await world.card();
        for (const query of ["foo=1", "type=TRANSFER", "sortBy=description", "limit=101", "page=0"]) {
            const reply = await world.payments(world.ana, card.id, query);
            assert.ok([400, 422].includes(reply.status), `${query}: ${String(reply.status)}`);
        }
        const range = await world.payments(world.ana, card.id, "from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z");
        assert.ok([400, 422].includes(range.status));
        assert.equal((await world.payments(world.ana, (await world.debit()).id)).status, 409);
        assert.equal((await world.payments(world.beto, card.id)).status, 404);
        assert.equal((await world.payments(world.ana, randomUUID())).status, 404);
    });
});

void test("R6/R7: otros metodos dan 405 con Allow", async () => {
    await withCardPaymentWorld(async (world, app) => {
        const card = await world.card();
        for (const method of ["PUT", "PATCH", "DELETE"]) {
            const reply = await app.call(method, `/api/v1/cuentas/${card.id}/pagos`, world.ana);
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "GET, HEAD, POST");
            assert.equal(errorCode(reply), "method_not_allowed");
        }
    });
});
