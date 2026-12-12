import { test } from "node:test";
import assert from "node:assert/strict";
import type { Body } from "./support/entities-support.js";
import { withMovementErrorWorld } from "./support/movement-error-http.js";

const MISSING = "00000000-0000-4000-8000-000000000000";

void test("R2, R4: POST de un gasto sin saldo responde insufficient_funds con el saldo exacto", async () => {
    await withMovementErrorWorld(async (world) => {
        const account = await world.debit(1_000);
        await world.assertRejected(
            world.ana,
            [account.id],
            () => world.post(world.ana, account.id, { type: "EXPENSE", amountInCents: 1_001, description: "x" }),
            { code: "insufficient_funds", availableInCents: 1_000 },
        );
        const exact = await world.post(world.ana, account.id, {
            type: "EXPENSE",
            amountInCents: 1_000,
            description: "justo",
        });
        assert.equal(exact.status, 201);
    });
});

void test("R2, R4: un gasto en una cuenta sin ingresos previos reporta disponible cero", async () => {
    await withMovementErrorWorld(async (world) => {
        const account = await world.debit(0);
        await world.assertRejected(
            world.ana,
            [account.id],
            () => world.post(world.ana, account.id, { type: "EXPENSE", amountInCents: 1, description: "x" }),
            { code: "insufficient_funds", availableInCents: 0 },
        );
    });
});

void test("R3, R4: POST de un gasto sobre el limite responde credit_limit_exceeded con el credito libre", async () => {
    await withMovementErrorWorld(async (world) => {
        const card = await world.card(10_000, 6_000);
        await world.assertRejected(
            world.ana,
            [card.id],
            () => world.post(world.ana, card.id, { type: "EXPENSE", amountInCents: 4_001, description: "x" }),
            { code: "credit_limit_exceeded", availableInCents: 4_000 },
        );
        const exact = await world.post(world.ana, card.id, { type: "EXPENSE", amountInCents: 4_000, description: "j" });
        assert.equal(exact.status, 201);
    });
});

void test("R2, R3: una transferencia saliente de una tarjeta o de una cuenta sin saldo usa el codigo de su origen", async () => {
    await withMovementErrorWorld(async (world) => {
        const card = await world.card(5_000);
        const debit = await world.debit(1_000);
        await world.assertRejected(
            world.ana,
            [card.id, debit.id],
            () =>
                world.post(world.ana, card.id, {
                    type: "TRANSFER",
                    amountInCents: 5_001,
                    description: "t",
                    destinationAccountId: debit.id,
                }),
            { code: "credit_limit_exceeded", availableInCents: 5_000 },
        );
        await world.assertRejected(
            world.ana,
            [card.id, debit.id],
            () =>
                world.post(world.ana, debit.id, {
                    type: "TRANSFER",
                    amountInCents: 1_001,
                    description: "t",
                    destinationAccountId: card.id,
                }),
            { code: "insufficient_funds", availableInCents: 1_000 },
        );
    });
});

void test("R2, R4: PUT que sube un gasto, baja un ingreso financiador o cambia a una tarjeta llena", async () => {
    await withMovementErrorWorld(async (world) => {
        const account = await world.debit(0);
        const full = await world.card(1_000, 1_000);
        const incomeId = await world.fund(world.ana, account.id, 5_000);
        const expense = await world.post(world.ana, account.id, {
            type: "EXPENSE",
            amountInCents: 4_500,
            description: "renta",
        });
        const expenseId = expense.body.id as string;
        const ids = [account.id, full.id];

        await world.assertRejected(
            world.ana,
            ids,
            () =>
                world.put(world.ana, account.id, expenseId, {
                    type: "EXPENSE",
                    amountInCents: 9_000,
                    accountId: account.id,
                    description: "renta",
                }),
            { code: "insufficient_funds", availableInCents: 5_000 },
        );
        await world.assertRejected(
            world.ana,
            ids,
            () =>
                world.put(world.ana, account.id, incomeId, {
                    type: "INCOME",
                    amountInCents: 4_000,
                    accountId: account.id,
                    description: "ingreso",
                }),
            { code: "insufficient_funds", availableInCents: 4_500 },
        );
        await world.assertRejected(
            world.ana,
            ids,
            () =>
                world.put(world.ana, account.id, expenseId, {
                    type: "EXPENSE",
                    amountInCents: 100,
                    accountId: full.id,
                    description: "renta",
                }),
            { code: "credit_limit_exceeded", availableInCents: 0 },
        );
    });
});

void test("R2, R4: DELETE de un ingreso que financia gastos responde insufficient_funds con el saldo actual", async () => {
    await withMovementErrorWorld(async (world) => {
        const account = await world.debit(0);
        const incomeId = await world.fund(world.ana, account.id, 5_000);
        const spent = await world.post(world.ana, account.id, {
            type: "EXPENSE",
            amountInCents: 4_500,
            description: "g",
        });
        assert.equal(spent.status, 201);
        await world.assertRejected(world.ana, [account.id], () => world.remove(world.ana, account.id, incomeId), {
            code: "insufficient_funds",
            availableInCents: 500,
        });
    });
});

void test("R6: POST con combinaciones invalidas de transferencia responde 400 con un detalle por campo", async () => {
    await withMovementErrorWorld(async (world) => {
        const account = await world.debit(10_000);
        const other = await world.debit(0);
        const cases: [string, Body, string][] = [
            ["sin destino", { type: "TRANSFER" }, "destinationAccountId"],
            ["mismo destino", { type: "TRANSFER", destinationAccountId: account.id }, "destinationAccountId"],
            ["con categoria", { type: "TRANSFER", destinationAccountId: other.id, category: "RENT" }, "category"],
            ["destino en ingreso", { type: "INCOME", destinationAccountId: other.id }, "destinationAccountId"],
            ["destino en gasto", { type: "EXPENSE", destinationAccountId: other.id }, "destinationAccountId"],
        ];
        for (const [name, extra, field] of cases) {
            const before = await world.snapshot(world.ana, [account.id, other.id]);
            const reply = await world.post(world.ana, account.id, { amountInCents: 100, description: "x", ...extra });
            assert.equal(reply.status, 400, name);
            const error = reply.body.error as Body;
            assert.equal(error.code, "invalid_request", name);
            const details = error.details as Body[];
            assert.equal(details.length, 1, name);
            assert.equal(details[0].field, field, name);
            assert.equal(typeof details[0].message, "string", name);
            assert.equal(details[0].availableInCents, undefined, name);
            assert.deepEqual(await world.snapshot(world.ana, [account.id, other.id]), before, name);
        }
    });
});

void test("R6: PUT con combinaciones invalidas responde el mismo 400 por campo", async () => {
    await withMovementErrorWorld(async (world) => {
        const account = await world.debit(0);
        const other = await world.debit(0);
        const incomeId = await world.fund(world.ana, account.id, 5_000);
        const cases: [string, Body, string][] = [
            ["sin destino", { type: "TRANSFER" }, "destinationAccountId"],
            ["con categoria", { type: "TRANSFER", destinationAccountId: other.id, category: "RENT" }, "category"],
            ["destino en ingreso", { type: "INCOME", destinationAccountId: other.id }, "destinationAccountId"],
            ["destino en gasto", { type: "EXPENSE", destinationAccountId: other.id }, "destinationAccountId"],
        ];
        for (const [name, extra, field] of cases) {
            const reply = await world.put(world.ana, account.id, incomeId, {
                amountInCents: 100,
                accountId: account.id,
                description: "x",
                ...extra,
            });
            assert.equal(reply.status, 400, name);
            const error = reply.body.error as Body;
            assert.equal(error.code, "invalid_request", name);
            const details = error.details as Body[];
            assert.equal(details.length, 1, name);
            assert.equal(details[0].field, field, name);
        }
    });
});

void test("R6, R7: el 400 por campo precede al 404 del destino y a todo 409", async () => {
    await withMovementErrorWorld(async (world) => {
        const account = await world.debit(100);
        const missingDestination = await world.post(world.ana, account.id, {
            type: "EXPENSE",
            amountInCents: 100,
            description: "x",
            destinationAccountId: MISSING,
        });
        assert.equal(missingDestination.status, 400);
        assert.equal(((missingDestination.body.error as Body).details as Body[])[0].field, "destinationAccountId");

        const overBalance = await world.post(world.ana, account.id, {
            type: "TRANSFER",
            amountInCents: 9_999,
            description: "x",
            destinationAccountId: MISSING,
            category: "RENT",
        });
        assert.equal(overBalance.status, 400);
        assert.equal(((overBalance.body.error as Body).details as Body[])[0].field, "category");

        const unknownDestination = await world.post(world.ana, account.id, {
            type: "TRANSFER",
            amountInCents: 1,
            description: "x",
            destinationAccountId: MISSING,
        });
        assert.equal(unknownDestination.status, 404);
        assert.equal((unknownDestination.body.error as Body).code, "not_found");
    });
});

void test("R6: un cuerpo que Zod rechaza conserva su 400 con el campo de Zod y sin disponible", async () => {
    await withMovementErrorWorld(async (world) => {
        const account = await world.debit(0);
        const reply = await world.post(world.ana, account.id, { type: "INCOME", amountInCents: 0, description: "x" });
        assert.equal(reply.status, 400);
        const error = reply.body.error as Body;
        assert.equal(error.code, "invalid_request");
        assert.ok(
            ((error.details as Body[] | undefined) ?? []).every((detail) => detail.availableInCents === undefined),
        );
    });
});
