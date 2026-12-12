import { test } from "node:test";
import assert from "node:assert/strict";
import type { Body } from "./support/entities-support.js";
import { withMovementErrorWorld } from "./support/movement-error-http.js";

const MISSING = "00000000-0000-4000-8000-000000000000";
const NOT_FOUND = { error: { code: "not_found", message: "The requested resource was not found." } };

void test("R5: cuenta ajena o inexistente responde el mismo 404 sin importar el saldo de la victima", async () => {
    await withMovementErrorWorld(async (world) => {
        const poor = await world.debit(0);
        const rich = await world.debit(9_999_999);
        const richCard = await world.card(1_000_000, 999_999);
        const spend = { type: "EXPENSE", amountInCents: 5_000_000_000, description: "x" };
        for (const intruder of [world.beto, world.admin]) {
            for (const victim of [poor.id, rich.id, richCard.id, MISSING]) {
                const reply = await world.post(intruder, victim, spend);
                assert.equal(reply.status, 404, victim);
                assert.deepEqual(reply.body, NOT_FOUND, victim);
            }
        }
    });
});

void test("R5: origen propio con destino ajeno o inexistente es 404 y nunca insufficient_funds", async () => {
    await withMovementErrorWorld(async (world) => {
        const victim = await world.debit(1_000);
        const mine = await world.debit(0, world.beto);
        const transfer = (destinationAccountId: string) =>
            world.post(world.beto, mine.id, {
                type: "TRANSFER",
                amountInCents: 50_000,
                description: "t",
                destinationAccountId,
            });
        for (const destination of [victim.id, MISSING]) {
            const reply = await transfer(destination);
            assert.equal(reply.status, 404);
            assert.deepEqual(reply.body, NOT_FOUND);
        }
        const own = await world.debit(0, world.beto);
        const rejected = await transfer(own.id);
        assert.equal(rejected.status, 409);
        assert.equal((rejected.body.error as Body).code, "insufficient_funds");
    });
});

void test("R5: PUT y DELETE de un movimiento ajeno responden 404 uniforme aunque la reversion fallaria", async () => {
    await withMovementErrorWorld(async (world) => {
        const account = await world.debit(0);
        const incomeId = await world.fund(world.ana, account.id, 5_000);
        await world.post(world.ana, account.id, { type: "EXPENSE", amountInCents: 4_500, description: "g" });
        for (const intruder of [world.beto, world.admin]) {
            const put = await world.put(intruder, account.id, incomeId, {
                type: "INCOME",
                amountInCents: 1,
                accountId: account.id,
                description: "x",
            });
            assert.equal(put.status, 404);
            assert.deepEqual(put.body, NOT_FOUND);
            const removed = await world.remove(intruder, account.id, incomeId);
            assert.equal(removed.status, 404);
            assert.deepEqual(removed.body, NOT_FOUND);
        }
        const own = await world.remove(world.ana, account.id, incomeId);
        assert.equal(own.status, 409);
        assert.equal(((own.body.error as Body).details as Body[])[0].availableInCents, 500);
    });
});

void test("R5: el cuerpo del dueno no contiene ids, limite, reserva ni texto del dominio", async () => {
    await withMovementErrorWorld(async (world) => {
        const card = await world.card(10_000, 6_000);
        const debit = await world.debit(100);
        const credit = await world.post(world.ana, card.id, {
            type: "EXPENSE",
            amountInCents: 9_999,
            description: "x",
        });
        const funds = await world.post(world.ana, debit.id, {
            type: "EXPENSE",
            amountInCents: 9_999,
            description: "x",
        });
        for (const reply of [credit, funds]) {
            const text = JSON.stringify(reply.body);
            assert.doesNotMatch(text, new RegExp(`${card.id}|${debit.id}|cannot have|credit limit|10000|6000`));
            const [detail] = (reply.body.error as Body).details as Body[];
            assert.deepEqual(Object.keys(detail).sort(), ["availableInCents", "field", "message"]);
        }
    });
});

void test("R7: los 409 de otras causas siguen siendo conflict sin details", async () => {
    await withMovementErrorWorld(async (world, app) => {
        const card = await world.card(100_000, 5_000);
        const source = await world.debit(50_000);
        const pay = (cardId: string, amountInCents: number) =>
            app.call("POST", `/api/v1/cuentas/${cardId}/pagos`, world.ana, {
                sourceAccountId: source.id,
                amountInCents,
            });
        const over = await pay(card.id, 5_001);
        assert.equal(over.status, 409);
        assert.deepEqual(over.body, {
            error: { code: "conflict", message: "The request conflicts with the current state of the resource." },
        });
        const clean = await world.card(100_000, 0);
        const noDebt = await pay(clean.id, 1);
        assert.equal(noDebt.status, 409);
        assert.equal((noDebt.body.error as Body).code, "conflict");
        assert.equal((noDebt.body.error as Body).details, undefined);

        const broke = await world.debit(10);
        const poor = await app.call("POST", `/api/v1/cuentas/${card.id}/pagos`, world.ana, {
            sourceAccountId: broke.id,
            amountInCents: 11,
        });
        assert.equal(poor.status, 409);
        assert.equal((poor.body.error as Body).code, "insufficient_funds");
        assert.equal(((poor.body.error as Body).details as Body[])[0].availableInCents, 10);
    });
});
