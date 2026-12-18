import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountType } from "../src/domain/enums.js";
import { errorCode } from "./support/entities-support.js";
import type { Actor, Body } from "./support/entities-support.js";
import { withInstallmentWorld } from "./support/installment-http.js";

// 10 de diciembre de 2026, mediodia en Ciudad de Mexico.
const FIXED_CLOCK = { now: () => new Date("2026-12-10T18:00:00Z") };
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const summaryPath = (id: string) => `/api/v1/cuentas/${id}/resumen`;
const SUMMARY_KEYS = [
    "accountId",
    "availableCreditInCents",
    "balanceInCents",
    "balanceInFavorInCents",
    "creditLimitInCents",
    "currentPaymentDueDate",
    "cutOffDay",
    "daysUntilCutOff",
    "daysUntilPaymentDue",
    "installmentDebtInCents",
    "name",
    "nextCutOffDate",
    "nextInstallmentsTotalInCents",
    "nextPaymentDueDate",
    "owedToMeInCents",
    "ownShareInCents",
    "paymentDueDays",
    "pendingInstallments",
    "totalDebtInCents",
    "type",
];
const ROW_KEYS = [
    "advancedInstallments",
    "description",
    "monthlyPaymentInCents",
    "nextChargeAmountInCents",
    "nextChargeDate",
    "paidInstallments",
    "partialPaidInCents",
    "purchaseId",
    "remainingDebtInCents",
    "remainingInstallments",
    "startDate",
    "totalInstallments",
];

void test("R1/R2: tarjeta con compras responde 200 con la forma exacta, no-store, sin userId ni envelope", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const purchase = await world.purchase(card.id);
        await world.pay(world.ana, String(purchase.id));
        const reply = await app.call("GET", summaryPath(card.id), world.ana);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), SUMMARY_KEYS);
        const rows = reply.body.pendingInstallments as Body[];
        assert.equal(rows.length, 1);
        assert.deepEqual(Object.keys(rows[0]).sort(), ROW_KEYS);
        assert.match(String(rows[0].startDate), ISO);
        assert.deepEqual(
            [rows[0].paidInstallments, rows[0].remainingInstallments, rows[0].monthlyPaymentInCents],
            [1, 5, 1_000],
        );
        assert.equal(
            rows[0].remainingDebtInCents,
            (await world.get(world.ana, String(purchase.id))).body.remainingDebtInCents,
        );
        assert.deepEqual(
            [reply.body.balanceInCents, reply.body.installmentDebtInCents, reply.body.totalDebtInCents],
            [1_000, 5_000, 6_000],
        );
        assert.equal(reply.body.nextInstallmentsTotalInCents, 0);

        const account = (await world.account(world.ana, card.id)).body;
        for (const key of [
            "balanceInCents",
            "creditLimitInCents",
            "availableCreditInCents",
            "cutOffDay",
            "name",
            "type",
        ]) {
            assert.equal(reply.body[key], account[key], key);
        }
        assert.equal(reply.body.accountId, card.id);
    });
});

void test("R1/R3: tarjeta sin compras, DEBIT y CASH", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card(world.ana, 50_000);
        const empty = await app.call("GET", summaryPath(card.id), world.ana);
        assert.deepEqual(empty.body, {
            accountId: card.id,
            name: "Tarjeta",
            type: "CREDIT",
            balanceInCents: 0,
            balanceInFavorInCents: 0,
            creditLimitInCents: 50_000,
            availableCreditInCents: 50_000,
            installmentDebtInCents: 0,
            totalDebtInCents: 0,
            cutOffDay: 15,
            nextCutOffDate: "2026-12-15",
            daysUntilCutOff: 5,
            paymentDueDays: null,
            nextPaymentDueDate: null,
            currentPaymentDueDate: null,
            daysUntilPaymentDue: null,
            nextInstallmentsTotalInCents: 0,
            pendingInstallments: [],
            owedToMeInCents: 0,
            ownShareInCents: 0,
        });
        const spend = await app.call("POST", `/api/v1/accounts/${card.id}/movements`, world.ana, {
            type: "EXPENSE",
            amountInCents: 50_000,
            category: "GROCERIES",
            description: "al limite",
        });
        assert.equal(spend.status, 201);
        const full = (await app.call("GET", summaryPath(card.id), world.ana)).body;
        assert.deepEqual([full.availableCreditInCents, full.totalDebtInCents], [0, 50_000]);
        const payback = await app.call("POST", `/api/v1/accounts/${card.id}/movements`, world.ana, {
            type: "INCOME",
            amountInCents: 20_000,
            description: "abono",
        });
        assert.equal(payback.status, 201, JSON.stringify(payback.body));
        const lowered = (await app.call("GET", summaryPath(card.id), world.ana)).body;
        assert.deepEqual([lowered.availableCreditInCents, lowered.totalDebtInCents], [20_000, 30_000]);

        for (const type of [AccountType.DEBIT, AccountType.CASH]) {
            const other = await world.card(world.ana, 0, type);
            const reply = await app.call("GET", summaryPath(other.id), world.ana);
            assert.equal(reply.status, 200);
            assert.equal(reply.body.type, type);
            assert.deepEqual(
                [
                    reply.body.creditLimitInCents,
                    reply.body.availableCreditInCents,
                    reply.body.cutOffDay,
                    reply.body.nextCutOffDate,
                    reply.body.daysUntilCutOff,
                    reply.body.paymentDueDays,
                    reply.body.nextPaymentDueDate,
                    reply.body.currentPaymentDueDate,
                    reply.body.daysUntilPaymentDue,
                    reply.body.installmentDebtInCents,
                    reply.body.totalDebtInCents,
                ],
                [null, null, null, null, null, null, null, null, null, 0, 0],
            );
            assert.deepEqual(reply.body.pendingInstallments, []);
        }
    }, FIXED_CLOCK);
});

void test("R6: 401 sin token; ajena, inexistente, mal formada, ajena en mayusculas y admin global dan el mismo 404; el dueño en mayusculas lee igual", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        assert.equal((await app.call("GET", summaryPath(card.id))).status, 401);
        const missing = await app.call("GET", summaryPath(randomUUID()), world.ana);
        assert.equal(missing.status, 404);
        assert.equal(errorCode(missing), "not_found");
        const attempts: [string, Actor][] = [
            [card.id, world.beto],
            [card.id, world.admin],
            [card.id.toUpperCase(), world.beto],
            ["no-es-uuid", world.ana],
            [randomUUID(), world.admin],
        ];
        for (const [id, who] of attempts) {
            const reply = await app.call("GET", summaryPath(id), who);
            assert.equal(reply.status, 404, id);
            assert.deepEqual(reply.body, missing.body);
        }
        assert.equal((await app.call("GET", summaryPath(card.id.toUpperCase()), world.ana)).status, 200);
        assert.equal((await app.call("GET", summaryPath(card.id), world.ana)).status, 200);
    });
});

void test("R6: el lector global lee el resumen de su propia cuenta", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card(world.lector);
        const reply = await app.call("GET", summaryPath(card.id), world.lector);
        assert.equal(reply.status, 200);
        assert.equal((await app.call("GET", summaryPath(card.id), world.ana)).status, 404);
    });
});

void test("R7: cualquier parametro de consulta es 400 invalid_request", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        for (const query of ["?x=1", `?cuenta=${card.id}`, "?page=1"]) {
            const reply = await app.call("GET", `${summaryPath(card.id)}${query}`, world.ana);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request");
        }
        const ajena = await app.call("GET", `${summaryPath(card.id)}?x=1`, world.beto);
        assert.equal(ajena.status, 400);
    });
});

void test("R7: otros metodos son 405 con Allow y HEAD no trae cuerpo", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const reply = await app.call(method, summaryPath(card.id), world.ana, {});
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "GET, HEAD");
            assert.equal(errorCode(reply), "method_not_allowed");
        }
        const head = await app.send("HEAD", summaryPath(card.id), { token: world.ana.token });
        assert.equal(head.status, 200);
        assert.equal(await head.text(), "");
        assert.equal((await app.call("POST", summaryPath(card.id))).status, 401);
    });
});

void test("R7: no existen /cuentas/:id, /cuentas ni las variantes en ingles o mixtas", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        for (const path of [
            `/api/v1/cuentas/${card.id}`,
            "/api/v1/cuentas",
            `/api/v1/accounts/${card.id}/resumen`,
            `/api/v1/accounts/${card.id}/summary`,
            `/api/v1/cuentas/${card.id}/summary`,
        ]) {
            assert.equal((await app.call("GET", path, world.ana)).status, 404, path);
        }
    });
});

void test("R8: el resumen no modifica cuenta, compras ni movimientos", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        await world.purchase(card.id);
        const snapshot = async () => ({
            account: (await world.account(world.ana, card.id)).body,
            list: (await world.list(world.ana, card.id)).body,
            movements: await world.movements(world.ana, card.id),
        });
        const before = await snapshot();
        for (let i = 0; i < 3; i += 1)
            assert.equal((await app.call("GET", summaryPath(card.id), world.ana)).status, 200);
        assert.deepEqual(await snapshot(), before);
    });
});

void test("R11: el resumen HTTP trae la fecha del proximo corte y los dias restantes", async () => {
    await withInstallmentWorld(
        async (world, app) => {
            const card = await world.card();
            const reply = await app.call("GET", summaryPath(card.id), world.ana);
            assert.deepEqual([reply.body.nextCutOffDate, reply.body.daysUntilCutOff], ["2027-01-15", 29]);
        },
        { now: () => new Date("2026-12-17T18:00:00Z") },
    );
});

void test("R8: el resumen HTTP trae la ventana de pago abierta, el ultimo dia y cerrada", async () => {
    const cases: [string, unknown[]][] = [
        ["2026-12-17T18:00:00Z", [20, "2027-02-04", "2027-01-04", 18]],
        ["2027-01-04T18:00:00Z", [20, "2027-02-04", "2027-01-04", 0]],
        ["2027-01-05T18:00:00Z", [20, "2027-02-04", null, null]],
    ];
    for (const [iso, expected] of cases) {
        await withInstallmentWorld(
            async (world, app) => {
                const card = await world.card(world.ana, 1_000_000, AccountType.CREDIT, 20);
                const reply = await app.call("GET", summaryPath(card.id), world.ana);
                assert.deepEqual(
                    [
                        reply.body.paymentDueDays,
                        reply.body.nextPaymentDueDate,
                        reply.body.currentPaymentDueDate,
                        reply.body.daysUntilPaymentDue,
                    ],
                    expected,
                    iso,
                );
            },
            { now: () => new Date(iso) },
        );
    }
});
