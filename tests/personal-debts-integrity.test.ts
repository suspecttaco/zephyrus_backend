import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountType } from "../src/domain/enums.js";
import type { Body } from "./support/entities-support.js";
import { withDebtWorld } from "./support/personal-debt-http.js";
import type { DebtWorld } from "./support/personal-debt-http.js";

const movementPath = (debit: string, id: unknown) => `/api/v1/accounts/${debit}/movements/${String(id)}`;

async function debtOnExpense(w: DebtWorld, debtAmount = 300) {
    const debit = await w.account(w.ana, AccountType.DEBIT, 5_000);
    const contact = await w.contact(w.ana, "Lupe");
    const expense = await w.movement(w.ana, debit, { type: "EXPENSE", amountInCents: 500, description: "Cena" });
    const debt = await w.ok(
        w.create(w.ana, {
            contactId: contact,
            concept: "Cena",
            amountInCents: debtAmount,
            source: { type: "MOVEMENT", movementId: expense.id },
        }),
    );
    return { debit, contact, expense, debt };
}

const putBody = (expense: Body, patch: Body = {}): Body => ({
    type: "EXPENSE",
    amountInCents: 500,
    accountId: expense.accountId,
    description: "Cena",
    date: expense.date,
    ...patch,
});

void test("R17: borrar un movimiento enlazado a una deuda, de cualquier estado, responde 409", async () => {
    await withDebtWorld(async (w) => {
        const { debit, expense, debt } = await debtOnExpense(w);
        assert.equal((await w.call("DELETE", movementPath(debit, expense.id), w.ana)).status, 409);
        await w.ok(w.collect(w.ana, String(debt.id), { amountInCents: 300 }));
        assert.equal((await w.call("DELETE", movementPath(debit, expense.id), w.ana)).status, 409);
        const free = await w.movement(w.ana, debit, { type: "EXPENSE", amountInCents: 10, description: "Libre" });
        assert.equal((await w.call("DELETE", movementPath(debit, free.id), w.ana)).status, 204);
    });
});

void test("R17: editar un movimiento enlazado: tipo, cuenta o monto por debajo de la deuda 409; descripcion, fecha y monto suficiente si", async () => {
    await withDebtWorld(async (w) => {
        const { debit, expense } = await debtOnExpense(w);
        const other = await w.account(w.ana, AccountType.DEBIT, 0, "Otra");
        const put = (patch: Body) => w.call("PUT", movementPath(debit, expense.id), w.ana, putBody(expense, patch));
        assert.equal((await put({ type: "INCOME" })).status, 409);
        assert.equal((await put({ accountId: other })).status, 409);
        assert.equal((await put({ amountInCents: 299 })).status, 409);
        assert.equal((await put({ amountInCents: 300 })).status, 200);
        assert.equal((await put({ description: "Cena familiar", date: "2026-11-05T12:00:00Z" })).status, 200);
        assert.equal(await w.balance(w.ana, debit), 4_500);
    });
});

void test("R17: el INCOME de un cobro no se edita ni se borra", async () => {
    await withDebtWorld(async (w) => {
        const { debit, debt } = await debtOnExpense(w);
        const collected = await w.ok(w.collect(w.ana, String(debt.id), { amountInCents: 100 }));
        const incomeId = (collected.collection as Body).movementId;
        const income = (await w.movements(w.ana, debit)).find((m) => m.id === incomeId);
        assert.ok(income);
        assert.equal((await w.call("DELETE", movementPath(debit, incomeId), w.ana)).status, 409);
        const edit = await w.call(
            "PUT",
            movementPath(debit, incomeId),
            w.ana,
            putBody(income, { type: "INCOME", description: "x" }),
        );
        assert.equal(edit.status, 409);
        const asExpense = await w.call(
            "PUT",
            movementPath(debit, incomeId),
            w.ana,
            putBody(income, { description: "x" }),
        );
        assert.equal(asExpense.status, 409);
        const withCategory = await w.call(
            "PUT",
            movementPath(debit, incomeId),
            w.ana,
            putBody(income, { type: "INCOME", category: "OTHER" }),
        );
        assert.equal(withCategory.status, 409);
        assert.equal(await w.balance(w.ana, debit), 4_600);
    });
});

void test("R17: contactos: archivar con deudas ACTIVE, cambiar el correo con deudas abiertas y borrar con deudas responden 409", async () => {
    await withDebtWorld(async (w) => {
        const { contact, debt } = await debtOnExpense(w);
        assert.equal((await w.call("POST", `/api/v1/contactos/${contact}/archivar`, w.ana, {})).status, 409);
        assert.equal(
            (await w.call("PATCH", `/api/v1/contactos/${contact}`, w.ana, { email: "a@example.test" })).status,
            409,
        );
        assert.equal((await w.call("PATCH", `/api/v1/contactos/${contact}`, w.ana, { name: "Lupe M" })).status, 200);
        assert.equal((await w.call("DELETE", `/api/v1/contactos/${contact}`, w.ana)).status, 409);

        await w.ok(w.collect(w.ana, String(debt.id), { amountInCents: 300 }));
        assert.equal(
            (await w.call("PATCH", `/api/v1/contactos/${contact}`, w.ana, { email: "a@example.test" })).status,
            200,
        );
        assert.equal((await w.call("DELETE", `/api/v1/contactos/${contact}`, w.ana)).status, 409);
        assert.equal((await w.call("POST", `/api/v1/contactos/${contact}/archivar`, w.ana, {})).status, 200);
    });
});

void test("R9, R22: borrar a un usuario acreedor de una deuda se lleva sus deudas personales", async () => {
    await withDebtWorld(async (w, app) => {
        await debtOnExpense(w);
        const reply = await w.call("DELETE", `/api/v1/usuarios/${w.ana.user.id}`, w.admin);
        assert.equal(reply.status, 204);
        assert.deepEqual(await app.repos.personalDebtRepository.findIdsByCreditor(w.ana.user.id), []);
    });
});

void test("R17: la cuenta de la deuda no se borra mientras tenga movimientos", async () => {
    await withDebtWorld(async (w) => {
        const { debit } = await debtOnExpense(w);
        assert.equal((await w.call("DELETE", `/api/v1/accounts/${debit}`, w.ana)).status, 409);
    });
});
