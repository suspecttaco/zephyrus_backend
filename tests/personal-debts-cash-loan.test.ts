import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountType } from "../src/domain/enums.js";
import type { Body } from "./support/entities-support.js";
import { errorCode } from "./support/entities-support.js";
import { withDebtWorld } from "./support/personal-debt-http.js";

void test("R25: prestamo de efectivo: 201 con forma exacta, saldo, salida sin categoria con marcas y cobro como devolucion", async () => {
    await withDebtWorld(async (w) => {
        const debit = await w.account(w.ana, AccountType.DEBIT, 1_000);
        const contact = await w.contact(w.ana, "Eva");
        const reply = await w.create(w.ana, {
            contactId: contact,
            concept: "Taxi",
            amountInCents: 400,
            source: { type: "CASH_LOAN", accountId: debit, date: "2026-11-02T12:00:00Z" },
        });
        assert.equal(reply.status, 201);
        const source = reply.body.source as Body;
        assert.equal(source.type, "CASH_LOAN");
        assert.equal(await w.balance(w.ana, debit), 600);
        assert.equal(reply.body.date, "2026-11-02T12:00:00.000Z");

        const outflow = (await w.movements(w.ana, debit)).find((m) => m.id === source.movementId);
        assert.ok(outflow);
        assert.equal(outflow.type, "EXPENSE");
        assert.equal(outflow.category, null);
        assert.equal(outflow.description, "Préstamo: Taxi (Eva)");
        assert.deepEqual(outflow.cashLoan, { debtId: reply.body.id });
        assert.equal((outflow.receivable as Body[]).length, 1);

        const collected = await w.ok(w.collect(w.ana, String(reply.body.id), { amountInCents: 150 }));
        assert.equal(await w.balance(w.ana, debit), 750);
        const income = (await w.movements(w.ana, debit)).find(
            (m) => m.id === (collected.collection as Body).movementId,
        );
        assert.ok(income);
        assert.equal(income.description, "Devolución: Taxi (Eva)");
        assert.deepEqual(income.reimbursement, {
            debtId: reply.body.id,
            collectionId: (collected.collection as Body).id,
            kind: "CASH_LOAN",
        });
    });
});

void test("R25: errores del prestamo: saldo insuficiente, suma exacta, CREDIT 422, cuenta ajena 404, archivado 409, {} 400, sin escrituras", async () => {
    await withDebtWorld(async (w) => {
        const debit = await w.account(w.ana, AccountType.DEBIT, 500);
        const card = await w.account(w.ana, AccountType.CREDIT);
        const foreign = await w.account(w.beto, AccountType.DEBIT, 500);
        const contact = await w.contact(w.ana);
        const loan = (accountId: string, amountInCents: number, contactId = contact) =>
            w.create(w.ana, { contactId, concept: "p", amountInCents, source: { type: "CASH_LOAN", accountId } });

        const poor = await loan(debit, 501);
        assert.equal(poor.status, 409);
        assert.equal(errorCode(poor), "insufficient_funds");
        assert.equal(await w.balance(w.ana, debit), 500);
        assert.equal((await w.list(w.ana)).body.total, 0);
        assert.equal((await loan(card, 100)).status, 422);
        assert.equal((await loan(foreign, 100)).status, 404);
        assert.equal((await loan("00000000-0000-4000-8000-000000000000", 100)).status, 404);
        assert.equal((await loan(debit, 100, "00000000-0000-4000-8000-000000000000")).status, 404);
        const missingAccount = await w.create(w.ana, {
            contactId: contact,
            concept: "p",
            amountInCents: 1,
            source: { type: "CASH_LOAN" },
        });
        assert.equal(missingAccount.status, 400);
        assert.equal((await loan(debit, 500)).status, 201);
        assert.equal(await w.balance(w.ana, debit), 0);

        const second = await w.account(w.ana, AccountType.CASH, 100);
        const archived = await w.contact(w.ana, "Archivado");
        await w.ok(w.call("POST", `/api/v1/contactos/${archived}/archivar`, w.ana, {}), 200);
        assert.equal((await loan(second, 50, archived)).status, 409);
        assert.equal(await w.balance(w.ana, second), 100);
    });
});

void test("R25/R11/R17: la salida no se anula, borra ni edita (salvo descripcion) y no se liga como MOVEMENT", async () => {
    await withDebtWorld(async (w) => {
        const debit = await w.account(w.ana, AccountType.DEBIT, 1_000);
        const contact = await w.contact(w.ana);
        const loan = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "p",
                amountInCents: 300,
                source: { type: "CASH_LOAN", accountId: debit },
            }),
        );
        const movementId = String((loan.source as Body).movementId);
        const path = `/api/v1/cuentas/${debit}/movimientos/${movementId}`;
        const edit = (patch: Body) =>
            w.call("PUT", path, w.ana, {
                type: "EXPENSE",
                amountInCents: 300,
                accountId: debit,
                description: "Préstamo: p",
                date: loan.date as string,
                ...patch,
            });

        assert.equal((await w.cancel(w.ana, String(loan.id))).status, 409);
        assert.equal((await w.call("DELETE", path, w.ana)).status, 409);
        assert.equal((await edit({ amountInCents: 301 })).status, 409);
        assert.equal((await edit({ category: "OTHER" })).status, 409);
        assert.equal((await edit({ type: "INCOME" })).status, 409);
        assert.equal((await edit({ date: "2026-01-01T00:00:00Z" })).status, 409);
        const renamed = await edit({ description: "Renombrado" });
        assert.equal(renamed.status, 200);
        assert.deepEqual(renamed.body.cashLoan, { debtId: loan.id });
        assert.equal(await w.balance(w.ana, debit), 700);
        const linkAgain = await w.create(w.ana, {
            contactId: contact,
            concept: "x",
            amountInCents: 10,
            source: { type: "MOVEMENT", movementId },
        });
        assert.equal(linkAgain.status, 422);
        assert.equal((await w.cancel(w.ana, String(loan.id))).status, 409);
    });
});

void test("R25/R14: idempotencia del prestamo: mismo cuerpo repite 200 sin segunda salida", async () => {
    await withDebtWorld(async (w) => {
        const debit = await w.account(w.ana, AccountType.DEBIT, 1_000);
        const contact = await w.contact(w.ana);
        const body = {
            contactId: contact,
            concept: "p",
            amountInCents: 300,
            source: { type: "CASH_LOAN", accountId: debit },
        };
        const headers = { "Idempotency-Key": "prestamo-123456" };
        const first = await w.create(w.ana, body, headers);
        const second = await w.create(w.ana, body, headers);
        assert.deepEqual([first.status, second.status], [201, 200]);
        assert.equal(await w.balance(w.ana, debit), 700);
        assert.equal((await w.movements(w.ana, debit)).filter((m) => m.type === "EXPENSE").length, 1);
    });
});

void test("R25/R13: dos prestamos simultaneos que exceden el saldo: un 201 y un error de saldo", async () => {
    await withDebtWorld(async (w) => {
        const debit = await w.account(w.ana, AccountType.DEBIT, 500);
        const contact = await w.contact(w.ana);
        const body = {
            contactId: contact,
            concept: "p",
            amountInCents: 400,
            source: { type: "CASH_LOAN", accountId: debit },
        };
        const replies = await Promise.all([w.create(w.ana, body), w.create(w.ana, body)]);
        assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 409]);
        assert.equal(await w.balance(w.ana, debit), 100);
    });
});
