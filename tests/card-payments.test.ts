import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { errorCode } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { withCardPaymentWorld } from "./support/card-payment-http.js";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const PAYMENT_KEYS = [
    "accountId",
    "amountInCents",
    "cashLoan",
    "category",
    "createdAt",
    "date",
    "description",
    "destinationAccountId",
    "id",
    "occurrenceDate",
    "postedDate",
    "receivable",
    "recurringPaymentId",
    "reimbursement",
    "type",
];

void test("R2: pago parcial responde 201 con la forma exacta y deja saldos coherentes", async () => {
    await withCardPaymentWorld(async (world) => {
        const card = await world.card(world.ana, 100_000, 20_000);
        const debit = await world.debit(world.ana, 60_000);
        const reply = await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 25_000 });

        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), ["card", "payment", "sourceAccount"]);
        const payment = reply.body.payment as Body;
        assert.deepEqual(Object.keys(payment).sort(), PAYMENT_KEYS);
        assert.match(String(payment.date), ISO);
        assert.deepEqual(
            [payment.type, payment.accountId, payment.destinationAccountId, payment.category, payment.amountInCents],
            ["TRANSFER", debit.id, card.id, null, 25_000],
        );
        assert.equal(payment.description, "Pago de tarjeta: Visa");
        assert.deepEqual(reply.body.card, {
            accountId: card.id,
            balanceInCents: 75_000,
            balanceInFavorInCents: 0,
            availableCreditInCents: 1_000_000 - 75_000 - 20_000,
            installmentReservedInCents: 20_000,
        });
        assert.deepEqual(reply.body.sourceAccount, { accountId: debit.id, balanceInCents: 35_000 });
        assert.deepEqual(await world.balances(world.ana, [card.id, debit.id]), [75_000, 35_000]);
    });
});

void test("R2/R4: el pago total deja saldo 0 y vale tambien desde efectivo, con descripcion y fecha propias", async () => {
    await withCardPaymentWorld(async (world) => {
        const card = await world.card(world.ana, 40_000);
        const cash = await world.cash(world.ana, 40_000);
        const reply = await world.pay(world.ana, card.id, {
            sourceAccountId: cash.id.toUpperCase(),
            amountInCents: 40_000,
            description: "Liquidacion",
            date: "2026-11-03T12:00:00Z",
        });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        const payment = reply.body.payment as Body;
        assert.deepEqual([payment.description, payment.date], ["Liquidacion", "2026-11-03T12:00:00.000Z"]);
        assert.equal((reply.body.card as Body).balanceInCents, 0);
        assert.deepEqual(await world.balances(world.ana, [card.id, cash.id]), [0, 0]);
    });
});

void test("R4/R11: D+1, deuda cero, saldo a favor y reserva sin deuda dan 409 sin cambios; el doble envio total da 201 y 409", async () => {
    await withCardPaymentWorld(async (world) => {
        const debit = await world.debit(world.ana, 500_000);
        const card = await world.card(world.ana, 30_000);
        const over = await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 30_001 });
        assert.equal(over.status, 409);
        assert.equal(errorCode(over), "conflict");
        assert.deepEqual(await world.balances(world.ana, [card.id, debit.id]), [30_000, 500_000]);

        const first = await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 30_000 });
        assert.equal(first.status, 201);
        const again = await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 30_000 });
        assert.equal(again.status, 409);
        assert.deepEqual(await world.balances(world.ana, [card.id, debit.id]), [0, 470_000]);

        const reserved = await world.card(world.ana, 0, 10_000);
        const noDebt = await world.pay(world.ana, reserved.id, { sourceAccountId: debit.id, amountInCents: 1 });
        assert.equal(noDebt.status, 409);

        const favor = await world.card(world.ana, 0);
        const credit = await world.app.call("POST", `/api/v1/cuentas/${favor.id}/movimientos`, world.ana, {
            type: "INCOME",
            amountInCents: 5_000,
            description: "reembolso",
        });
        assert.equal(credit.status, 201);
        const onFavor = await world.pay(world.ana, favor.id, { sourceAccountId: debit.id, amountInCents: 1 });
        assert.equal(onFavor.status, 409);
        assert.equal((await world.balances(world.ana, [favor.id]))[0], -5_000);
        assert.equal((await world.balances(world.ana, [debit.id]))[0], 470_000);
    });
});

void test("R11: dos pagos parciales iguales son dos pagos", async () => {
    await withCardPaymentWorld(async (world) => {
        const debit = await world.debit();
        const card = await world.card(world.ana, 50_000);
        const body = { sourceAccountId: debit.id, amountInCents: 10_000 };
        const first = await world.pay(world.ana, card.id, body);
        const second = await world.pay(world.ana, card.id, body);
        assert.deepEqual([first.status, second.status], [201, 201]);
        assert.notEqual((first.body.payment as Body).id, (second.body.payment as Body).id);
        assert.equal((await world.balances(world.ana, [card.id]))[0], 30_000);
    });
});

void test("R3: tarjeta no CREDIT, origen CREDIT, origen igual a la tarjeta y saldo insuficiente dan 409 sin filas nuevas, el ultimo con insufficient_funds", async () => {
    await withCardPaymentWorld(async (world) => {
        const card = await world.card(world.ana, 50_000);
        const otherCard = await world.card(world.ana, 5_000);
        const debit = await world.debit(world.ana, 1_000);
        const cases: [string, string, Body][] = [
            ["destino debito", debit.id, { sourceAccountId: debit.id, amountInCents: 1 }],
            ["origen tarjeta", card.id, { sourceAccountId: otherCard.id, amountInCents: 1 }],
            ["origen igual", card.id, { sourceAccountId: card.id, amountInCents: 1 }],
            ["saldo insuficiente", card.id, { sourceAccountId: debit.id, amountInCents: 1_001 }],
        ];
        const before = await world.balances(world.ana, [card.id, otherCard.id, debit.id]);
        const rows = await Promise.all([card.id, otherCard.id, debit.id].map((id) => world.movementIds(world.ana, id)));
        for (const [name, cardId, body] of cases) {
            const reply = await world.pay(world.ana, cardId, body);
            assert.equal(reply.status, 409, name);
            if (name === "saldo insuficiente") {
                assert.equal(errorCode(reply), "insufficient_funds", name);
                assert.deepEqual((reply.body.error as Body).details, [
                    {
                        field: "amountInCents",
                        message: "The amount exceeds the available balance.",
                        availableInCents: 1_000,
                    },
                ]);
            } else {
                assert.equal(errorCode(reply), "conflict", name);
                assert.equal((reply.body.error as Body).details, undefined, name);
            }
        }
        assert.deepEqual(await world.balances(world.ana, [card.id, otherCard.id, debit.id]), before);
        assert.deepEqual(
            await Promise.all([card.id, otherCard.id, debit.id].map((id) => world.movementIds(world.ana, id))),
            rows,
        );
    });
});

void test("R2/R3: 400 por campo invalido va antes que 404 y 409", async () => {
    await withCardPaymentWorld(async (world) => {
        const card = await world.card();
        const debit = await world.debit();
        const invalid: Body[] = [
            {},
            { sourceAccountId: debit.id },
            { amountInCents: 5 },
            { sourceAccountId: "no-es-uuid", amountInCents: 5 },
            { sourceAccountId: debit.id, amountInCents: 0 },
            { sourceAccountId: debit.id, amountInCents: 1.5 },
            { sourceAccountId: debit.id, amountInCents: 5, description: "" },
            { sourceAccountId: debit.id, amountInCents: 5, date: "2026-12-01" },
            { sourceAccountId: debit.id, amountInCents: 5, extra: true },
        ];
        for (const body of invalid) {
            const reply = await world.pay(world.ana, card.id, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.equal(errorCode(reply), "invalid_request");
        }
        const stranger = await world.pay(world.ana, randomUUID(), { sourceAccountId: debit.id, amountInCents: 0 });
        assert.equal(stranger.status, 400);
        assert.deepEqual(await world.balances(world.ana, [card.id, debit.id]), [100_000, 500_000]);
    });
});
