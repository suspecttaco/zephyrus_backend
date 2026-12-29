import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { errorCode, rows } from "./support/entities-support.js";
import { withHouseholdDebtWorld } from "./support/household-debt-http.js";

const DEBT_KEYS = [
    "amountInCents",
    "cancelledAt",
    "collectedInCents",
    "concept",
    "createdAt",
    "creditorUserId",
    "debtorUserId",
    "dispute",
    "dueDate",
    "expenseId",
    "groupId",
    "id",
    "notes",
    "remainingInCents",
    "role",
    "settledAt",
    "status",
    "updatedAt",
].sort();

const COLLECTION_KEYS = ["amountInCents", "collectedBy", "createdAt", "debtId", "id", "remainingAfterInCents"];

void test("R1/R5: deuda con gasto nuevo: 201, claves exactas, saldo cruzado y gasto con el total para el pagador", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const reply = await w.create(w.beto, w.newExpenseBody({ concept: "  Super  ", notes: " leche " }));
        assert.equal(reply.status, 201);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), DEBT_KEYS);
        assert.equal(reply.body.role, "creditor");
        assert.equal(reply.body.status, "ACTIVE");
        assert.equal(reply.body.concept, "Super");
        assert.equal(reply.body.notes, "leche");
        assert.equal(reply.body.remainingInCents, 3_000);
        assert.equal(reply.body.creditorUserId, w.beto.user.id);
        assert.equal(reply.body.debtorUserId, w.carla.user.id);
        assert.equal(reply.body.dispute, null);

        const nets = await w.nets();
        assert.equal(nets.get(w.beto.user.id), 3_000);
        assert.equal(nets.get(w.carla.user.id), -3_000);

        const expense = await w.app.call("GET", `/api/v1/gastos/${String(reply.body.expenseId)}`, w.beto);
        assert.equal(expense.body.amountInCents, 9_000);
        assert.equal(expense.body.paidBy, w.beto.user.id);
    });
});

void test("R2: deuda sobre gasto existente: el acreedor es el pagador, el exceso por 1 centavo da 409 y la suma exacta 201", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const expense = await w.app.seedExpense({ group: w.group, paidBy: w.beto.user, amountInCents: 1_000 });
        const body = (amountInCents: number, debtorId = w.carla.user.id) =>
            w.newExpenseBody({ amountInCents, debtorId }, {});
        const existing = (amountInCents: number, debtorId = w.carla.user.id) => ({
            ...body(amountInCents, debtorId),
            source: { type: "EXPENSE", expenseId: expense.id },
        });
        const over = await w.create(w.beto, existing(1_001));
        assert.equal(over.status, 409);
        const first = await w.create(w.beto, existing(600));
        assert.equal(first.status, 201);
        assert.equal(first.body.expenseId, expense.id);
        const exhausted = await w.create(w.beto, existing(401, w.dora.user.id));
        assert.equal(exhausted.status, 409);
        assert.equal(errorCode(exhausted), "conflict");
        const exact = await w.create(w.beto, existing(400, w.dora.user.id));
        assert.equal(exact.status, 201);
        const duplicate = await w.create(w.beto, existing(1));
        assert.equal(duplicate.status, 409);
    });
});

void test("R2/R4: gasto ajeno o de otro pagador: no pagador 403, gestor puede, gasto inexistente 422", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const expense = await w.app.seedExpense({ group: w.group, paidBy: w.beto.user, amountInCents: 1_000 });
        const source = { type: "EXPENSE", expenseId: expense.id };
        const base = { groupId: w.group.id, debtorId: w.carla.user.id, concept: "x", amountInCents: 100, source };
        assert.equal((await w.create(w.dora, base)).status, 403);
        const byManager = await w.create(w.ana, base);
        assert.equal(byManager.status, 201);
        assert.equal(byManager.body.role, "manager");
        assert.equal(byManager.body.creditorUserId, w.beto.user.id);
        const missing = await w.create(w.beto, {
            ...base,
            source: { type: "EXPENSE", expenseId: "99999999-9999-4999-8999-999999999999" },
        });
        assert.equal(missing.status, 422);
    });
});

void test("R3: validacion estricta: 400 por campo, sin escrituras", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const bad: Record<string, unknown>[] = [
            { amountInCents: 0 },
            { amountInCents: 1.5 },
            { amountInCents: "100" },
            { concept: "" },
            { concept: "x".repeat(201) },
            { notes: "x".repeat(501) },
            { debtorId: "no-uuid" },
            { extra: true },
            { source: { type: "OTHER" } },
            { source: { type: "NEW_EXPENSE", categoryId: w.categoryId, description: "x" } },
            { source: { type: "EXPENSE", expenseId: "x" } },
        ];
        for (const override of bad) {
            const reply = await w.create(w.beto, w.newExpenseBody(override));
            assert.equal(reply.status, 400, JSON.stringify(override));
            assert.equal(errorCode(reply), "invalid_request");
        }
        assert.equal((await w.list(w.beto)).body.total, 0);
        assert.deepEqual(
            [...(await w.nets()).values()].filter((net) => net !== 0),
            [],
        );
    });
});

void test("R4: errores de creacion sin escrituras: 401, 403, 422 y limites de monto", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const lectorGlobal = await w.app.actor(UserRole.READER);
        const cases: [string, Parameters<typeof w.create>[0], Record<string, unknown>, number][] = [
            ["anonimo", undefined, {}, 401],
            ["lector global", lectorGlobal, { amountInCents: 0 }, 403],
            ["lector del hogar", w.lector, {}, 403],
            ["no miembro", w.ajeno, {}, 403],
            ["hogar inexistente", w.beto, { groupId: "99999999-9999-4999-8999-999999999999" }, 403],
            ["deudor no miembro", w.beto, { debtorId: w.ajeno.user.id }, 422],
            ["deudor inexistente", w.beto, { debtorId: "99999999-9999-4999-8999-999999999999" }, 422],
            ["mismo deudor y acreedor", w.beto, { debtorId: w.beto.user.id }, 422],
            ["monto mayor al gasto", w.beto, { amountInCents: 9_001 }, 422],
        ];
        for (const [name, who, override, status] of cases) {
            const reply = await w.create(who, w.newExpenseBody(override));
            assert.equal(reply.status, status, name);
        }
        assert.equal((await w.list(w.beto)).body.total, 0);
        assert.equal((await w.app.call("GET", `/api/v1/gastos?grupo=${w.group.id}`, w.ana)).body.total, 0);
        assert.deepEqual(
            [...(await w.nets()).values()].filter((net) => net !== 0),
            [],
        );
    });
});

void test("R4: solo un gestor puede fijar paidBy distinto del solicitante", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const forbidden = await w.create(w.beto, w.newExpenseBody({}, { paidBy: w.dora.user.id }));
        assert.equal(forbidden.status, 403);
        const allowed = await w.create(w.ana, w.newExpenseBody({}, { paidBy: w.dora.user.id }));
        assert.equal(allowed.status, 201);
        assert.equal(allowed.body.creditorUserId, w.dora.user.id);
        assert.equal(allowed.body.role, "manager");
    });
});

void test("R6/R7: privacidad, listado con filtros, orden y paginacion, y resumen", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const first = await w.debt(w.beto, w.newExpenseBody({ amountInCents: 1_000, concept: "uno" }));
        const second = await w.debt(
            w.beto,
            w.newExpenseBody({ amountInCents: 2_000, concept: "dos", debtorId: w.dora.user.id }),
        );
        const other = await w.debt(
            w.dora,
            w.newExpenseBody({ amountInCents: 500, concept: "tres", debtorId: w.beto.user.id }),
        );

        assert.equal((await w.get(w.carla, String(first.id))).body.role, "debtor");
        assert.equal((await w.get(w.ana, String(first.id))).body.role, "manager");
        assert.equal((await w.get(w.admin, String(first.id))).status, 403);
        for (const who of [w.dora, w.lector]) {
            const reply = await w.get(who, String(first.id));
            assert.equal(reply.status, 404);
            assert.equal(JSON.stringify(reply.body).includes("uno"), false);
        }
        assert.equal((await w.get(w.ajeno, String(first.id))).status, 403);
        assert.equal((await w.get(w.beto, "no-es-uuid")).status, 404);
        assert.equal((await w.collections(w.dora, String(first.id))).status, 404);

        const visible = async (who: typeof w.beto, query = "") =>
            rows((await w.list(who, query)).body).map((row) => row.concept);
        assert.deepEqual(await visible(w.beto), ["tres", "dos", "uno"]);
        assert.deepEqual(await visible(w.carla), ["uno"]);
        assert.deepEqual(await visible(w.dora), ["tres", "dos"]);
        assert.equal((await w.list(w.ajeno)).status, 403);
        assert.deepEqual(await visible(w.beto, "rol=acreedor"), ["dos", "uno"]);
        assert.deepEqual(await visible(w.beto, "rol=deudor"), ["tres"]);
        assert.deepEqual(await visible(w.beto, "sortBy=amountInCents&order=asc"), ["tres", "uno", "dos"]);
        assert.deepEqual(await visible(w.beto, `deudorId=${w.dora.user.id}`), ["dos"]);
        assert.deepEqual(await visible(w.beto, `acreedorId=${w.dora.user.id}`), ["tres"]);
        assert.deepEqual(await visible(w.beto, `gastoId=${String(second.expenseId)}`), ["dos"]);
        assert.deepEqual(await visible(w.beto, "estado=SETTLED"), []);
        assert.deepEqual(await visible(w.beto, "desde=2999-01-01"), []);
        assert.equal((await w.list(w.beto, "desde=2026-12-02&hasta=2026-12-01")).status, 400);
        assert.equal((await w.list(w.beto, "rol=otro")).status, 400);
        const page = await w.list(w.beto, "limit=2&page=2&sortBy=amountInCents&order=asc");
        assert.deepEqual(
            rows(page.body).map((row) => row.concept),
            ["dos"],
        );
        assert.equal(page.body.total, 3);
        assert.equal(page.body.totalPages, 2);
        assert.equal(other.role, "creditor");

        const summary = (await w.summary(w.beto)).body;
        assert.equal(summary.owedToMeInCents, 3_000);
        assert.equal(summary.iOweInCents, 500);
        assert.equal(summary.owedToMeCount, 2);
        assert.equal(summary.iOweCount, 1);
        assert.equal((await w.summary(w.ajeno)).status, 403);
        const empty = (await w.summary(w.lector)).body;
        assert.deepEqual([empty.owedToMeInCents, empty.iOweInCents, empty.byPerson], [0, 0, []]);
        assert.equal(
            (await w.app.call("GET", `/api/v1/deudas-hogar/resumen?grupo=${w.group.id}&x=1`, w.beto)).status,
            400,
        );
    });
});

void test("R6: ExpenseDto.debts solo para acreedor, deudor y gestores", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const debt = await w.debt();
        const expenseId = String(debt.expenseId);
        const debtsOf = async (who: typeof w.beto) =>
            ((await w.app.call("GET", `/api/v1/gastos/${expenseId}`, who)).body.debts ?? null) as unknown;
        const expected = [{ id: debt.id, debtorUserId: w.carla.user.id, amountInCents: 3_000, status: "ACTIVE" }];
        for (const who of [w.beto, w.carla, w.ana]) assert.deepEqual(await debtsOf(who), expected);
        for (const who of [w.dora, w.lector]) assert.deepEqual(await debtsOf(who), []);
        const listed = await w.app.call("GET", `/api/v1/gastos?grupo=${w.group.id}`, w.dora);
        assert.deepEqual(
            rows(listed.body).map((row) => row.debts),
            [[]],
        );
    });
});

void test("R8/R9: cobros parciales y liquidacion automatica; el saldo cruzado se revierte", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const debt = await w.debt();
        const id = String(debt.id);
        const first = await w.collect(w.beto, id, 1_000);
        assert.equal(first.status, 201);
        assert.deepEqual(Object.keys(first.body.collection as object).sort(), COLLECTION_KEYS);
        assert.equal((first.body.collection as Record<string, unknown>).remainingAfterInCents, 2_000);
        assert.equal((first.body.debt as Record<string, unknown>).collectedInCents, 1_000);
        assert.equal((await w.nets()).get(w.beto.user.id), 2_000);

        assert.equal((await w.collect(w.beto, id, 2_001)).status, 409);
        assert.equal((await w.collect(w.carla, id, 1)).status, 403);
        assert.equal((await w.collect(w.dora, id, 1)).status, 404);
        assert.equal((await w.collect(w.beto, id, 0)).status, 400);
        assert.equal((await w.collect(w.ana, id, 500)).status, 201);

        const last = await w.collect(w.beto, id, 1_500);
        assert.equal(last.status, 201);
        const settled = await w.get(w.beto, id);
        assert.equal(settled.body.status, "SETTLED");
        assert.notEqual(settled.body.settledAt, null);
        assert.equal((await w.nets()).get(w.beto.user.id) ?? 0, 0);
        assert.equal((await w.collect(w.beto, id, 1)).status, 409);
        assert.equal((await w.cancel(w.beto, id)).status, 409);

        const history = await w.collections(w.carla, id);
        assert.deepEqual(
            rows(history.body).map((row) => row.amountInCents),
            [1_500, 500, 1_000],
        );
        assert.equal(history.body.total, 3);
    });
});

void test("R10: disputa, retiro, redisputa, KEEP y CANCEL", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const id = String((await w.debt()).id);
        assert.equal((await w.dispute(w.beto, id)).status, 403);
        assert.equal((await w.dispute(w.dora, id)).status, 404);
        assert.equal((await w.dispute(w.carla, id, "")).status, 400);
        const disputed = await w.dispute(w.carla, id, "monto erroneo");
        assert.equal(disputed.status, 200);
        assert.equal(disputed.body.status, "DISPUTED");
        const dispute = disputed.body.dispute as Record<string, unknown>;
        assert.deepEqual([dispute.reason, dispute.resolution], ["monto erroneo", "OPEN"]);
        assert.equal((await w.nets()).get(w.beto.user.id), 3_000);
        assert.equal((await w.collect(w.beto, id, 100)).status, 409);
        assert.equal((await w.dispute(w.carla, id)).status, 409);

        const withdrawn = await w.withdraw(w.carla, id);
        assert.equal(withdrawn.body.status, "ACTIVE");
        assert.equal((withdrawn.body.dispute as Record<string, unknown>).resolution, "WITHDRAWN");
        assert.equal((await w.withdraw(w.carla, id)).status, 409);
        assert.equal((await w.dispute(w.carla, id)).status, 200);
        assert.equal((await w.resolve(w.carla, id, "KEEP")).status, 403);
        const kept = await w.resolve(w.beto, id, "KEEP");
        assert.equal(kept.body.status, "ACTIVE");
        assert.equal((kept.body.dispute as Record<string, unknown>).resolution, "KEPT");
        assert.equal((await w.dispute(w.carla, id)).status, 409);
        assert.equal((await w.resolve(w.beto, id, "KEEP")).status, 409);
        assert.equal((await w.resolve(w.beto, id, "otro" as never)).status, 400);

        const second = String((await w.debt(w.beto, w.newExpenseBody({ amountInCents: 1_000 }))).id);
        await w.dispute(w.carla, second);
        const cancelled = await w.resolve(w.ana, second, "CANCEL");
        assert.equal(cancelled.body.status, "CANCELLED");
        assert.equal(cancelled.body.dispute, null);
        assert.equal((await w.nets()).get(w.beto.user.id), 3_000);
    });
});

void test("R10: CANCEL con cobros previos es 409 y la disputa con cobros esta permitida", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const id = String((await w.debt()).id);
        await w.collect(w.beto, id, 500);
        assert.equal((await w.dispute(w.carla, id)).status, 200);
        assert.equal((await w.resolve(w.beto, id, "CANCEL")).status, 409);
        assert.equal((await w.get(w.beto, id)).body.status, "DISPUTED");
    });
});

void test("R11: anular revierte el saldo y deja el gasto intacto; con cobros, repetido o por el deudor falla", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const debt = await w.debt();
        const id = String(debt.id);
        assert.equal((await w.cancel(w.carla, id)).status, 403);
        assert.equal((await w.cancel(w.dora, id)).status, 404);
        const cancelled = await w.cancel(w.beto, id);
        assert.equal(cancelled.status, 200);
        assert.equal(cancelled.body.status, "CANCELLED");
        assert.notEqual(cancelled.body.cancelledAt, null);
        assert.equal((await w.nets()).get(w.beto.user.id) ?? 0, 0);
        assert.equal(
            (await w.app.call("GET", `/api/v1/gastos/${String(debt.expenseId)}`, w.beto)).body.amountInCents,
            9_000,
        );
        assert.equal((await w.cancel(w.beto, id)).status, 409);

        const withCollection = String((await w.debt()).id);
        await w.collect(w.beto, withCollection, 1);
        assert.equal((await w.cancel(w.ana, withCollection)).status, 409);
    });
});

void test("R12: escenario numerico: deuda de 300 y gasto inverso de 100 netean a 200; el cobro de 200 deja el par en cero", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const debt = await w.debt(w.beto, w.newExpenseBody({ amountInCents: 300 }, { spentInCents: 1_000 }));
        const registered = await w.app.call("POST", "/api/v1/gastos", w.carla, {
            groupId: w.group.id,
            categoryId: w.categoryId,
            description: "inverso",
            amountInCents: 100,
            split: [{ userId: w.beto.user.id, amountInCents: 100 }],
        });
        assert.equal(registered.status, 201);
        const nets = await w.nets();
        assert.equal(nets.get(w.beto.user.id), 200);
        assert.equal(nets.get(w.carla.user.id), -200);
        assert.equal((await w.collect(w.beto, String(debt.id), 200)).status, 201);
        assert.equal((await w.nets()).get(w.beto.user.id) ?? 0, 0);
    });
});

void test("R16: idempotencia en alta y cobro: repeticion 200, cuerpo distinto 409, clave invalida 400, otro usuario no la comparte", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const headers = { "Idempotency-Key": "clave-alta-0001" };
        const first = await w.create(w.beto, w.newExpenseBody(), headers);
        assert.equal(first.status, 201);
        const again = await w.create(w.beto, w.newExpenseBody(), headers);
        assert.equal(again.status, 200);
        assert.equal(again.headers.get("idempotent-replayed"), "true");
        assert.equal(again.body.id, first.body.id);
        assert.equal((await w.list(w.beto)).body.total, 1);
        assert.equal((await w.app.call("GET", `/api/v1/gastos?grupo=${w.group.id}`, w.ana)).body.total, 1);
        assert.equal((await w.create(w.beto, w.newExpenseBody({ amountInCents: 3_001 }), headers)).status, 409);
        assert.equal((await w.create(w.beto, w.newExpenseBody(), { "Idempotency-Key": "corta" })).status, 400);
        assert.equal((await w.create(w.dora, w.newExpenseBody(), headers)).status, 201);

        const id = String(first.body.id);
        const cobro = { "Idempotency-Key": "clave-cobro-001" };
        assert.equal((await w.collect(w.beto, id, 500, cobro)).status, 201);
        const replay = await w.collect(w.beto, id, 500, cobro);
        assert.equal(replay.status, 200);
        assert.equal(replay.headers.get("idempotent-replayed"), "true");
        assert.equal((await w.collections(w.beto, id)).body.total, 1);
        assert.equal((await w.collect(w.beto, id, 501, cobro)).status, 409);
        assert.equal((await w.get(w.beto, id)).body.collectedInCents, 500);
    });
});

void test("R17: limite de 100 cobros por deuda", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const id = String(
            (await w.debt(w.beto, w.newExpenseBody({ amountInCents: 5_000 }, { spentInCents: 5_000 }))).id,
        );
        for (let index = 0; index < 100; index += 1) assert.equal((await w.collect(w.beto, id, 1)).status, 201);
        assert.equal((await w.collect(w.beto, id, 1)).status, 409);
        assert.equal((await w.collections(w.beto, id, "limit=100")).body.total, 100);
    });
});

void test("R19: notificaciones transaccionales a la contraparte, sin concepto ni notas", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const debt = await w.debt(w.beto, w.newExpenseBody({ concept: "secreto-concepto", notes: "secreto-notas" }));
        const id = String(debt.id);
        await w.collect(w.beto, id, 1_000);
        await w.dispute(w.carla, id, "secreto-motivo");
        await w.resolve(w.beto, id, "KEEP");
        const forDebtor = await w.notices(w.carla);
        const forCreditor = await w.notices(w.beto);
        assert.deepEqual(forDebtor.map((row) => row.type).sort(), [
            "HOUSEHOLD_DEBT_COLLECTED",
            "HOUSEHOLD_DEBT_CREATED",
            "HOUSEHOLD_DEBT_DISPUTE_RESOLVED",
        ]);
        assert.deepEqual(
            forCreditor.map((row) => row.type),
            ["HOUSEHOLD_DEBT_DISPUTED"],
        );
        assert.deepEqual(await w.notices(w.dora), []);
        assert.deepEqual(await w.notices(w.ana), []);
        for (const row of [...forDebtor, ...forCreditor]) {
            assert.equal(row.householdDebtId, id);
            assert.equal(String(row.message).includes("secreto"), false);
        }
    });
});

void test("R21: 405 con Allow y query desconocida 400", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const id = String((await w.debt()).id);
        const allow = async (method: string, path: string) =>
            (
                await w.app.call(method, path, w.beto, method === "POST" || method === "PUT" ? {} : undefined)
            ).headers.get("allow");
        assert.equal(await allow("PUT", "/api/v1/deudas-hogar"), "GET, HEAD, POST");
        assert.equal(await allow("POST", "/api/v1/deudas-hogar/resumen"), "GET, HEAD");
        assert.equal(await allow("DELETE", `/api/v1/deudas-hogar/${id}`), "GET, HEAD");
        assert.equal(await allow("PUT", `/api/v1/deudas-hogar/${id}/cobros`), "GET, HEAD, POST");
        for (const action of ["disputar", "retirar-disputa", "resolver-disputa", "anular"]) {
            assert.equal(await allow("GET", `/api/v1/deudas-hogar/${id}/${action}`), "POST", action);
        }
        assert.equal((await w.app.call("GET", `/api/v1/deudas-hogar/${id}?x=1`, w.beto)).status, 400);
        assert.equal((await w.list(w.beto, "x=1")).status, 400);
    });
});
