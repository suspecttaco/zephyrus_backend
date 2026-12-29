import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountType } from "../src/domain/enums.js";
import { errorCode, rows } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { DEBTS, withDebtWorld } from "./support/personal-debt-http.js";

const DEBT_KEYS = [
    "account",
    "amountInCents",
    "collectedInCents",
    "contact",
    "createdAt",
    "date",
    "dueDate",
    "dueNowInCents",
    "id",
    "remainingInCents",
    "source",
    "status",
    "concept",
    "updatedAt",
].sort();

const COLLECTION_KEYS = ["accountId", "amountInCents", "createdAt", "debtId", "id", "movementId", "note"];

void test("R1/R6: deuda desde un movimiento existente: 201 con forma exacta, exceso por 1 centavo 409, suma exacta 201", async () => {
    await withDebtWorld(async (w) => {
        const debit = await w.account(w.ana, AccountType.DEBIT, 10_000);
        const spent = await w.movement(w.ana, debit, { type: "EXPENSE", amountInCents: 500, description: "Cena" });
        const ana = await w.contact(w.ana, "Ana C");
        const bob = await w.contact(w.ana, "Bob C");

        const created = await w.create(w.ana, {
            contactId: ana,
            concept: "  Cena  ",
            amountInCents: 300,
            source: { type: "MOVEMENT", movementId: spent.id },
        });
        assert.equal(created.status, 201);
        assert.equal(created.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(created.body).sort(), DEBT_KEYS);
        assert.equal(created.body.status, "ACTIVE");
        assert.equal(created.body.concept, "Cena");
        assert.equal(created.body.remainingInCents, 300);
        assert.equal(created.body.dueNowInCents, 300);
        assert.deepEqual(created.body.contact, { id: ana, name: "Ana C" });
        assert.deepEqual(created.body.account, { id: debit, name: "Cuenta DEBIT" });
        assert.deepEqual(created.body.source, { type: "MOVEMENT", movementId: spent.id });

        const over = await w.create(w.ana, {
            contactId: bob,
            concept: "x",
            amountInCents: 201,
            source: { type: "MOVEMENT", movementId: spent.id },
        });
        assert.equal(over.status, 409);
        const exact = await w.create(w.ana, {
            contactId: bob,
            concept: "x",
            amountInCents: 200,
            source: { type: "MOVEMENT", movementId: spent.id },
        });
        assert.equal(exact.status, 201);
        assert.equal(await w.balance(w.ana, debit), 9_500);
    });
});

void test("R1/R5: movimientos y contactos invalidos: INCOME 422, ajeno 404, archivado 409, sin DEBIT/CASH 422 sin escrituras", async () => {
    await withDebtWorld(async (w) => {
        const debit = await w.account(w.ana, AccountType.DEBIT, 10_000);
        const income = await w.movement(w.ana, debit, { type: "INCOME", amountInCents: 100, description: "Pago" });
        const expense = await w.movement(w.ana, debit, { type: "EXPENSE", amountInCents: 100, description: "Gasto" });
        const contact = await w.contact(w.ana);
        const body = (movementId: unknown, contactId = contact) => ({
            contactId,
            concept: "x",
            amountInCents: 50,
            source: { type: "MOVEMENT", movementId },
        });

        assert.equal((await w.create(w.ana, body(income.id))).status, 422);
        assert.equal((await w.create(w.ana, body("00000000-0000-4000-8000-000000000000"))).status, 404);
        assert.equal((await w.create(w.ana, body(expense.id, "00000000-0000-4000-8000-000000000000"))).status, 404);
        const otherContact = await w.contact(w.beto);
        assert.equal((await w.create(w.ana, body(expense.id, otherContact))).status, 404);
        assert.equal((await w.create(w.beto, body(expense.id, otherContact))).status, 404);

        await w.ok(w.call("POST", `/api/v1/contactos/${contact}/archivar`, w.ana, {}), 200);
        assert.equal((await w.create(w.ana, body(expense.id))).status, 409);
        assert.equal(rows((await w.list(w.ana)).body).length, 0);
    });
});

void test("R10(a): sin cuenta DEBIT/CASH el alta responde 422 en las tres fuentes y sin escrituras; con solo CASH procede", async () => {
    await withDebtWorld(async (w) => {
        const card = await w.account(w.ana, AccountType.CREDIT);
        const spent = await w.movement(w.ana, card, { type: "EXPENSE", amountInCents: 500, description: "Tarjeta" });
        const contact = await w.contact(w.ana);

        const movementReply = await w.create(w.ana, {
            contactId: contact,
            concept: "x",
            amountInCents: 100,
            source: { type: "MOVEMENT", movementId: spent.id },
        });
        assert.equal(movementReply.status, 422);
        assert.equal(errorCode(movementReply), "unprocessable_entity");
        const before = await w.balance(w.ana, card);
        const expenseReply = await w.create(w.ana, {
            contactId: contact,
            concept: "x",
            amountInCents: 100,
            source: { type: "NEW_EXPENSE", accountId: card, spentInCents: 400, description: "Nuevo" },
        });
        assert.equal(expenseReply.status, 422);
        assert.equal(await w.balance(w.ana, card), before);
        assert.equal((await w.movements(w.ana, card)).length, 1);

        const cash = await w.account(w.ana, AccountType.CASH, 1_000);
        const withCash = await w.create(w.ana, {
            contactId: contact,
            concept: "x",
            amountInCents: 100,
            source: { type: "MOVEMENT", movementId: spent.id },
        });
        assert.equal(withCash.status, 201);
        assert.equal(await w.balance(w.ana, cash), 1_000);
    });
});

void test("R2: gasto nuevo con deuda: movimiento visible, saldo, deuda mayor al gasto 422, saldo insuficiente sin deuda", async () => {
    await withDebtWorld(async (w) => {
        const debit = await w.account(w.ana, AccountType.DEBIT, 1_000);
        const contact = await w.contact(w.ana);
        const reply = await w.create(w.ana, {
            contactId: contact,
            concept: "Tacos",
            amountInCents: 200,
            source: {
                type: "NEW_EXPENSE",
                accountId: debit,
                spentInCents: 600,
                category: "GROCERIES",
                description: "Comida",
            },
        });
        assert.equal(reply.status, 201);
        assert.equal(await w.balance(w.ana, debit), 400);
        const marks = (await w.movements(w.ana, debit)).find((m) => m.description === "Comida");
        assert.ok(marks);
        assert.deepEqual(
            (marks.receivable as Body[]).map((r) => r.remainingInCents),
            [200],
        );
        assert.equal((reply.body.source as Body).movementId, marks.id);

        const tooMuch = await w.create(w.ana, {
            contactId: contact,
            concept: "x",
            amountInCents: 601,
            source: { type: "NEW_EXPENSE", accountId: debit, spentInCents: 600, description: "x" },
        });
        assert.equal(tooMuch.status, 422);
        const poor = await w.create(w.ana, {
            contactId: contact,
            concept: "x",
            amountInCents: 100,
            source: { type: "NEW_EXPENSE", accountId: debit, spentInCents: 5_000, description: "x" },
        });
        assert.equal(poor.status, 409);
        assert.equal(await w.balance(w.ana, debit), 400);
        assert.equal(rows((await w.list(w.ana)).body).length, 1);
    });
});

void test("R3: validacion 400 por campo, {} incluido, sin 5xx", async () => {
    await withDebtWorld(async (w) => {
        const empty = await w.create(w.ana, {});
        assert.equal(empty.status, 400);
        const fields = ((empty.body.error as Body).details as { field: string }[]).map((d) => d.field);
        assert.ok(fields.includes("contactId") && fields.includes("concept") && fields.includes("amountInCents"));
        const contact = await w.contact(w.ana);
        const base = { contactId: contact, concept: "x", amountInCents: 1 };
        for (const bad of [
            { ...base, source: { type: "MOVEMENT" } },
            { ...base, source: { type: "OTRO" } },
            { ...base, source: { type: "MOVEMENT", movementId: "no-uuid" } },
            { ...base, source: { type: "CASH_LOAN", accountId: "00000000-0000-4000-8000-000000000000", extra: 1 } },
            {
                ...base,
                amountInCents: 0,
                source: { type: "CASH_LOAN", accountId: "00000000-0000-4000-8000-000000000000" },
            },
            { ...base, concept: " ", source: { type: "CASH_LOAN", accountId: "00000000-0000-4000-8000-000000000000" } },
            { ...base, extra: true, source: { type: "CASH_LOAN", accountId: "00000000-0000-4000-8000-000000000000" } },
            { ...base, source: { type: "CASH_LOAN" } },
        ]) {
            assert.equal((await w.create(w.ana, bad)).status, 400, JSON.stringify(bad));
        }
        assert.equal((await w.list(w.ana, "sortBy=nope")).status, 400);
        assert.equal((await w.list(w.ana, "estado=NOPE")).status, 400);
        assert.equal((await w.summary(w.ana)).status, 200);
        assert.equal((await w.call("GET", `${DEBTS}/resumen?x=1`, w.ana)).status, 400);
    });
});

void test("R5/R19: 401 sin token, 403 al lector antes de validar, 404 uniforme a otro usuario y al admin", async () => {
    await withDebtWorld(async (w) => {
        const cash = await w.account(w.ana, AccountType.CASH, 1_000);
        const contact = await w.contact(w.ana);
        const loan = {
            contactId: contact,
            concept: "x",
            amountInCents: 100,
            source: { type: "CASH_LOAN", accountId: cash },
        };
        assert.equal((await w.create(undefined, loan)).status, 401);
        assert.equal((await w.create(w.lectorGlobal, {})).status, 403);
        assert.equal((await w.create(w.lectorGlobal, loan)).status, 403);

        const created = await w.ok(w.create(w.ana, loan));
        const id = String(created.id);
        for (const who of [w.beto, w.lectorGlobal, w.admin]) {
            assert.equal((await w.get(who, id)).status, 404);
            assert.equal((await w.collections(who, id)).status, 404);
        }
        for (const who of [w.beto, w.admin]) {
            assert.equal((await w.collect(who, id, { amountInCents: 10 })).status, 404);
            assert.equal((await w.cancel(who, id)).status, 404);
        }
        assert.equal((await w.collect(w.lectorGlobal, id, { amountInCents: 10 })).status, 403);
        assert.equal((await w.cancel(w.lectorGlobal, id)).status, 403);
        assert.equal((await w.list(w.lectorGlobal)).status, 200);
        assert.equal(rows((await w.list(w.lectorGlobal)).body).length, 0);
        assert.equal(rows((await w.list(w.beto)).body).length, 0);
        assert.equal(rows((await w.list(w.admin)).body).length, 0);
        assert.equal((await w.get(w.ana, "no-es-uuid")).status, 404);
        assert.equal((await w.call("PUT", DEBTS, w.ana, {})).status, 405);
        assert.equal((await w.call("PUT", DEBTS, w.ana, {})).headers.get("allow"), "GET, HEAD, POST");
        assert.equal((await w.call("DELETE", `${DEBTS}/${id}`, w.ana)).headers.get("allow"), "GET, HEAD");
    });
});

void test("R7: listado con filtros, orden, paginacion y aislamiento; cobros mas recientes primero", async () => {
    await withDebtWorld(async (w) => {
        const cash = await w.account(w.ana, AccountType.CASH, 10_000);
        const [c1, c2] = [await w.contact(w.ana, "Uno"), await w.contact(w.ana, "Dos")];
        const loan = (contactId: string, amountInCents: number) =>
            w.ok(
                w.create(w.ana, {
                    contactId,
                    concept: `p${String(amountInCents)}`,
                    amountInCents,
                    source: { type: "CASH_LOAN", accountId: cash },
                }),
            );
        const d1 = await loan(c1, 100);
        const d2 = await loan(c2, 300);
        await loan(c1, 200);
        await w.ok(w.collect(w.ana, String(d1.id), { amountInCents: 100 }));

        assert.equal((await w.list(w.ana, "estado=SETTLED")).body.total, 1);
        assert.equal((await w.list(w.ana, `contactId=${c1}`)).body.total, 2);
        assert.equal((await w.list(w.ana, `cuentaId=${cash}`)).body.total, 3);
        assert.equal((await w.list(w.ana, "hasta=2000-01-01")).body.total, 0);
        assert.equal((await w.list(w.ana, "desde=2000-01-01&hasta=2999-01-01")).body.total, 3);
        const byAmount = await w.list(w.ana, "sortBy=amountInCents&order=asc&limit=2&page=2");
        assert.deepEqual(
            rows(byAmount.body).map((r) => r.amountInCents),
            [300],
        );
        assert.equal(byAmount.body.total, 3);
        const byRemaining = rows((await w.list(w.ana, "sortBy=remainingInCents&order=desc")).body).map(
            (r) => r.remainingInCents,
        );
        assert.deepEqual(byRemaining, [300, 200, 0]);

        await w.ok(w.collect(w.ana, String(d2.id), { amountInCents: 50 }));
        await w.ok(w.collect(w.ana, String(d2.id), { amountInCents: 60 }));
        const cobros = await w.collections(w.ana, String(d2.id));
        assert.deepEqual(
            rows(cobros.body).map((r) => r.amountInCents),
            [60, 50],
        );
        assert.deepEqual(Object.keys(rows(cobros.body)[0]).sort(), COLLECTION_KEYS);
        assert.equal((await w.collections(w.ana, String(d2.id), "limit=1&page=2")).body.total, 2);
    });
});

void test("R8: resumen por contacto, cuenta y conceptos; saldadas y anuladas no cuentan; sin deudas vacio", async () => {
    await withDebtWorld(async (w) => {
        assert.deepEqual((await w.summary(w.ana)).body, {
            totalRemainingInCents: 0,
            dueNowInCents: 0,
            count: 0,
            byContact: [],
        });
        const cash = await w.account(w.ana, AccountType.CASH, 10_000, "Efectivo");
        const debit = await w.account(w.ana, AccountType.DEBIT, 10_000, "Banco");
        const [bea, ced] = [await w.contact(w.ana, "Bea"), await w.contact(w.ana, "Ced")];
        const loan = (contactId: string, accountId: string, amountInCents: number, concept: string) =>
            w.ok(w.create(w.ana, { contactId, concept, amountInCents, source: { type: "CASH_LOAN", accountId } }));
        await loan(bea, cash, 300, "a");
        await loan(bea, debit, 100, "b");
        const settled = await loan(ced, cash, 50, "c");
        const cancelled = await w.ok(
            w.create(w.ana, {
                contactId: ced,
                concept: "d",
                amountInCents: 70,
                source: { type: "NEW_EXPENSE", accountId: debit, spentInCents: 70, description: "g" },
            }),
        );
        await w.ok(w.collect(w.ana, String(settled.id), { amountInCents: 50 }));
        await w.ok(w.cancel(w.ana, String(cancelled.id)), 200);

        const { body } = await w.summary(w.ana);
        assert.equal(body.totalRemainingInCents, 400);
        assert.equal(body.dueNowInCents, 400);
        assert.equal(body.count, 2);
        const contacts = body.byContact as Body[];
        assert.equal(contacts.length, 1);
        assert.equal(contacts[0].contactName, "Bea");
        assert.equal(contacts[0].count, 2);
        assert.deepEqual(
            (contacts[0].byAccount as Body[]).map((a) => [a.accountName, a.remainingInCents]),
            [
                ["Efectivo", 300],
                ["Banco", 100],
            ],
        );
        assert.deepEqual(
            (contacts[0].concepts as Body[]).map((c) => c.concept),
            ["a", "b"],
        );
        assert.equal(contacts[0].conceptsTruncated, undefined);
    });
});

void test("R9/R10/R12/R15: cobro parcial y total: INCOME enlazado, saldo de cuenta, exceso 409, liquidacion automatica", async () => {
    await withDebtWorld(async (w) => {
        const debit = await w.account(w.ana, AccountType.DEBIT, 2_000);
        const contact = await w.contact(w.ana, "Dani");
        const debt = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "Cena",
                amountInCents: 300,
                source: { type: "NEW_EXPENSE", accountId: debit, spentInCents: 500, description: "Cena" },
            }),
        );
        const id = String(debt.id);
        assert.equal(await w.balance(w.ana, debit), 1_500);

        const first = await w.collect(w.ana, id, { amountInCents: 100, note: "  efectivo " });
        assert.equal(first.status, 201);
        assert.deepEqual(Object.keys(first.body).sort(), ["collection", "debt"]);
        assert.deepEqual(Object.keys(first.body.collection as Body).sort(), COLLECTION_KEYS);
        assert.equal((first.body.collection as Body).note, "efectivo");
        assert.equal((first.body.debt as Body).collectedInCents, 100);
        assert.equal(await w.balance(w.ana, debit), 1_600);

        const income = (await w.movements(w.ana, debit)).find(
            (m) => m.type === "INCOME" && m.description === "Cobro: Cena (Dani)",
        );
        assert.ok(income);
        assert.equal(income.category, null);
        assert.deepEqual(income.reimbursement, {
            debtId: id,
            collectionId: (first.body.collection as Body).id,
            kind: "EXPENSE",
        });
        assert.equal((first.body.collection as Body).movementId, income.id);

        assert.equal((await w.collect(w.ana, id, { amountInCents: 201 })).status, 409);
        const last = await w.collect(w.ana, id, { amountInCents: 200 });
        assert.equal(last.status, 201);
        assert.equal((last.body.debt as Body).status, "SETTLED");
        assert.equal((last.body.debt as Body).remainingInCents, 0);
        assert.equal(await w.balance(w.ana, debit), 1_800);
        assert.equal((await w.collect(w.ana, id, { amountInCents: 1 })).status, 409);
        assert.equal((await w.cancel(w.ana, id)).status, 409);
    });
});

void test("R10(b): cuenta destino por defecto, explicita, ambigua 400, CREDIT 422, ajena 404, nunca INCOME en CREDIT", async () => {
    await withDebtWorld(async (w) => {
        const card = await w.account(w.ana, AccountType.CREDIT);
        const cash = await w.account(w.ana, AccountType.CASH, 1_000, "Efectivo");
        const contact = await w.contact(w.ana);
        const foreign = await w.account(w.beto, AccountType.DEBIT);
        const spent = await w.movement(w.ana, card, { type: "EXPENSE", amountInCents: 900, description: "Tarjeta" });
        const debt = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "x",
                amountInCents: 900,
                source: { type: "MOVEMENT", movementId: spent.id },
            }),
        );
        const id = String(debt.id);

        // La cuenta de la deuda es CREDIT: con una sola DEBIT/CASH esa es el destino.
        assert.equal((await w.collect(w.ana, id, { amountInCents: 100 })).status, 201);
        assert.equal(await w.balance(w.ana, cash), 1_100);

        const debit = await w.account(w.ana, AccountType.DEBIT, 0, "Banco");
        const ambiguous = await w.collect(w.ana, id, { amountInCents: 100 });
        assert.equal(ambiguous.status, 400);
        assert.deepEqual((ambiguous.body.error as Body).details, [
            { field: "accountId", message: "accountId is required when there are several cash or debit accounts" },
        ]);
        assert.equal((await w.collect(w.ana, id, { amountInCents: 100, accountId: debit })).status, 201);
        assert.equal(await w.balance(w.ana, debit), 100);
        assert.equal((await w.collect(w.ana, id, { amountInCents: 100, accountId: card })).status, 422);
        assert.equal((await w.collect(w.ana, id, { amountInCents: 100, accountId: foreign })).status, 404);
        assert.equal(
            (await w.collect(w.ana, id, { amountInCents: 100, accountId: "00000000-0000-4000-8000-000000000000" }))
                .status,
            404,
        );
        assert.equal((await w.movements(w.ana, card)).filter((m) => m.type === "INCOME").length, 0);
    });
});

void test("R10(c): sin ninguna DEBIT/CASH al cobrar responde 422 sin escribir; con la cuenta de la deuda DEBIT/CASH el cobro entra ahi", async () => {
    await withDebtWorld(async (w) => {
        const card = await w.account(w.ana, AccountType.CREDIT);
        const cash = await w.account(w.ana, AccountType.CASH, 0, "Efectivo");
        const contact = await w.contact(w.ana);
        const spent = await w.movement(w.ana, card, { type: "EXPENSE", amountInCents: 900, description: "Tarjeta" });
        const debt = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "x",
                amountInCents: 300,
                source: { type: "MOVEMENT", movementId: spent.id },
            }),
        );
        const id = String(debt.id);
        await w.ok(w.call("DELETE", `/api/v1/cuentas/${cash}`, w.ana), 204);

        const rejected = await w.collect(w.ana, id, { amountInCents: 100 });
        assert.equal(rejected.status, 422);
        assert.equal((await w.get(w.ana, id)).body.collectedInCents, 0);
        assert.equal((await w.collections(w.ana, id)).body.total, 0);
        assert.equal((await w.movements(w.ana, card)).filter((m) => m.type === "INCOME").length, 0);

        const debit = await w.account(w.ana, AccountType.DEBIT, 1_000, "Banco");
        const loan = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "p",
                amountInCents: 300,
                source: { type: "CASH_LOAN", accountId: debit },
            }),
        );
        const extra = await w.account(w.ana, AccountType.CASH, 0, "Otra");
        assert.equal((await w.collect(w.ana, String(loan.id), { amountInCents: 100 })).status, 201);
        assert.equal(await w.balance(w.ana, debit), 800);
        assert.equal(await w.balance(w.ana, extra), 0);
    });
});

void test("R11: anular sin cobros; con cobro, repetida y prestamo 409; el gasto sigue", async () => {
    await withDebtWorld(async (w) => {
        const debit = await w.account(w.ana, AccountType.DEBIT, 5_000);
        const contact = await w.contact(w.ana);
        const mk = (amountInCents: number) =>
            w.ok(
                w.create(w.ana, {
                    contactId: contact,
                    concept: "x",
                    amountInCents,
                    source: { type: "NEW_EXPENSE", accountId: debit, spentInCents: 500, description: "Gasto" },
                }),
            );
        const free = await mk(100);
        const cancelled = await w.cancel(w.ana, String(free.id), { note: "error" });
        assert.equal(cancelled.status, 200);
        assert.equal(cancelled.body.status, "CANCELLED");
        assert.equal(cancelled.body.cancelReason, "CREDITOR");
        assert.equal((await w.cancel(w.ana, String(free.id))).status, 409);
        assert.equal((await w.collect(w.ana, String(free.id), { amountInCents: 1 })).status, 409);
        assert.equal(await w.balance(w.ana, debit), 4_500);

        const paid = await mk(100);
        await w.ok(w.collect(w.ana, String(paid.id), { amountInCents: 10 }));
        assert.equal((await w.cancel(w.ana, String(paid.id))).status, 409);

        const loan = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "p",
                amountInCents: 100,
                source: { type: "CASH_LOAN", accountId: debit },
            }),
        );
        assert.equal((await w.cancel(w.ana, String(loan.id))).status, 409);
        assert.equal(await w.balance(w.ana, debit), 3_910);
    });
});

void test("R14: idempotencia: repeticion 200 con Idempotent-Replayed, cuerpo distinto 409, clave invalida 400", async () => {
    await withDebtWorld(async (w) => {
        const cash = await w.account(w.ana, AccountType.CASH, 1_000);
        const contact = await w.contact(w.ana);
        const body = {
            contactId: contact,
            concept: "x",
            amountInCents: 400,
            source: { type: "CASH_LOAN", accountId: cash },
        };
        const key = { "Idempotency-Key": "clave-12345678" };
        const first = await w.create(w.ana, body, key);
        assert.equal(first.status, 201);
        const again = await w.create(w.ana, body, key);
        assert.equal(again.status, 200);
        assert.equal(again.headers.get("idempotent-replayed"), "true");
        assert.deepEqual(again.body, first.body);
        assert.equal(await w.balance(w.ana, cash), 600);
        assert.equal((await w.create(w.ana, { ...body, amountInCents: 401 }, key)).status, 409);
        assert.equal((await w.create(w.ana, body, { "Idempotency-Key": "corta" })).status, 400);
        assert.equal((await w.create(w.beto, body, key)).status, 404);
        assert.equal((await w.create(w.ana, body)).status, 201);
        assert.equal(await w.balance(w.ana, cash), 200);

        const id = String(first.body.id);
        const ckey = { "Idempotency-Key": "cobro-12345678" };
        const c1 = await w.collect(w.ana, id, { amountInCents: 100 }, ckey);
        const c2 = await w.collect(w.ana, id, { amountInCents: 100 }, ckey);
        assert.equal(c1.status, 201);
        assert.equal(c2.status, 200);
        assert.equal(c2.headers.get("idempotent-replayed"), "true");
        assert.deepEqual(c2.body.collection, c1.body.collection);
        assert.equal(await w.balance(w.ana, cash), 300);
        assert.equal((await w.collect(w.ana, id, { amountInCents: 101 }, ckey)).status, 409);
    });
});

void test("R21: limite de 500 deudas abiertas por acreedor y de 200 cobros por deuda", async () => {
    await withDebtWorld(async (w, app) => {
        const cash = await w.account(w.ana, AccountType.CASH, 2_000_000);
        const contact = await w.contact(w.ana);
        const { PersonalDebt } = await import("../src/domain/entities/personal-debt.js");
        const { PersonalDebtOrigin } = await import("../src/domain/enums.js");
        const { randomUUID } = await import("node:crypto");
        const seed = await w.movement(w.ana, cash, { type: "EXPENSE", amountInCents: 1, description: "base" });
        for (let index = 0; index < 499; index += 1) {
            await app.repos.personalDebtRepository.save(
                PersonalDebt.create({
                    id: randomUUID(),
                    creditorUserId: w.ana.user.id,
                    contactId: contact,
                    concept: "s",
                    amountInCents: 1,
                    origin: PersonalDebtOrigin.MOVEMENT,
                    movementId: seed.id as string,
                    creditorAccountId: cash,
                    date: new Date(),
                }),
            );
        }
        const loan = {
            contactId: contact,
            concept: "p",
            amountInCents: 500,
            source: { type: "CASH_LOAN", accountId: cash },
        };
        const last = await w.create(w.ana, loan);
        assert.equal(last.status, 201);
        assert.equal((await w.create(w.ana, loan)).status, 409);
        assert.equal(await w.balance(w.ana, cash), 2_000_000 - 1 - 500);

        const id = String(last.body.id);
        for (let index = 0; index < 200; index += 1) {
            await w.ok(w.collect(w.ana, id, { amountInCents: 1 }));
        }
        assert.equal((await w.collect(w.ana, id, { amountInCents: 1 })).status, 409);
    });
});

void test("R7/R19: filtrar por un contacto o cuenta ajenos o inexistentes responde 404; los propios 200", async () => {
    await withDebtWorld(async (w) => {
        const debit = await w.account(w.ana, AccountType.DEBIT, 500);
        const contact = await w.contact(w.ana);
        const foreignContact = await w.contact(w.beto);
        const foreignAccount = await w.account(w.beto, AccountType.DEBIT, 0);
        const ghost = "00000000-0000-4000-8000-000000000000";
        assert.equal((await w.list(w.ana, `contactId=${contact}&cuentaId=${debit}`)).status, 200);
        for (const query of [
            `contactId=${foreignContact}`,
            `contactId=${ghost}`,
            `cuentaId=${foreignAccount}`,
            `cuentaId=${ghost}`,
        ]) {
            assert.equal((await w.list(w.ana, query)).status, 404, query);
        }
    });
});
