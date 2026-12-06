import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountType, MovementCategory, MovementType } from "../src/domain/enums.js";
import { errorCode, withEntities } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./support/entities-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import { addAccount, addMovement } from "./support/report-facts.js";

const CLOCK = { now: () => new Date("2026-11-24T18:00:00Z") };
const PATH = "/api/v1/reportes/mensual";
const REPORT_KEYS = [
    "byAccount",
    "byCategory",
    "byPerson",
    "cardPayments",
    "cards",
    "cashLoansInCents",
    "from",
    "loanRepaymentsInCents",
    "month",
    "netAfterReimbursementsInCents",
    "netCashInCents",
    "netInCents",
    "reimbursementsInCents",
    "timeZone",
    "to",
    "totalExpensesInCents",
    "totalIncomeInCents",
];
const CARD_KEYS = [
    "accountId",
    "balanceInCents",
    "chargesInCents",
    "creditLimitInCents",
    "installmentDebtInCents",
    "name",
    "paymentsInCents",
    "totalDebtInCents",
];

const monthly = (app: EntitiesApp, who?: Actor, query = ""): Promise<Reply> =>
    app.call("GET", query === "" ? PATH : `${PATH}?${query}`, who);
const data = (reply: Reply): Body => reply.body.data as Body;

async function seedOwn(app: EntitiesApp, who: Actor) {
    const debit = await addAccount(app.repos, { userId: who.user.id, name: "Nomina" });
    const card = await addAccount(app.repos, { userId: who.user.id, name: "Visa", type: AccountType.CREDIT });
    await addMovement(app.repos, debit.id, { type: MovementType.INCOME, amountInCents: 20_000 });
    await addMovement(app.repos, debit.id, { amountInCents: 1_500, category: MovementCategory.GROCERIES });
    await addMovement(app.repos, card.id, { amountInCents: 2_500 });
    await addMovement(app.repos, debit.id, { type: MovementType.TRANSFER, amountInCents: 800, to: card.id });
    return { debit, card };
}

void test("R1/R3/R4/R5/R7/R8: responde 200 con envelope data, no-store y la forma exacta del reporte", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const { debit, card } = await seedOwn(app, ana);
        const reply = await monthly(app, ana, "mes=2026-11");
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body), ["data"]);
        const report = data(reply);
        assert.deepEqual(Object.keys(report).sort(), REPORT_KEYS);
        assert.equal(report.month, "2026-11");
        assert.equal(report.from, "2026-11-01T06:00:00.000Z");
        assert.equal(report.to, "2026-12-01T06:00:00.000Z");
        assert.equal(report.timeZone, "America/Mexico_City");
        assert.equal(report.totalIncomeInCents, 20_000);
        assert.equal(report.totalExpensesInCents, 4_000);
        assert.equal(report.netInCents, 16_000);
        assert.deepEqual(report.byCategory, [
            { category: "OTHER", totalInCents: 2_500 },
            { category: "GROCERIES", totalInCents: 1_500 },
        ]);
        assert.deepEqual(report.byAccount, [
            {
                accountId: debit.id,
                name: "Nomina",
                type: "DEBIT",
                incomeInCents: 20_000,
                expensesInCents: 1_500,
                reimbursementsInCents: 0,
                cashLoansInCents: 0,
                loanRepaymentsInCents: 0,
            },
            {
                accountId: card.id,
                name: "Visa",
                type: "CREDIT",
                incomeInCents: 0,
                expensesInCents: 2_500,
                reimbursementsInCents: 0,
                cashLoansInCents: 0,
                loanRepaymentsInCents: 0,
            },
        ]);
        assert.deepEqual(report.byPerson, []);
        assert.deepEqual(report.cardPayments, {
            totalInCents: 800,
            payments: [{ accountId: card.id, name: "Visa", totalInCents: 800, count: 1 }],
        });
        const [row] = report.cards as Body[];
        assert.deepEqual(Object.keys(row).sort(), CARD_KEYS);
        assert.deepEqual(row, {
            accountId: card.id,
            name: "Visa",
            chargesInCents: 2_500,
            paymentsInCents: 800,
            balanceInCents: 0,
            creditLimitInCents: 100_000,
            installmentDebtInCents: 0,
            totalDebtInCents: 0,
        });
    }, CLOCK);
});

void test("R1/R12: un usuario sin cuentas recibe 200 con ceros y arreglos vacios", async () => {
    await withEntities(async (app) => {
        const reply = await monthly(app, await app.actor());
        assert.equal(reply.status, 200);
        assert.deepEqual(data(reply), {
            month: "2026-11",
            from: "2026-11-01T06:00:00.000Z",
            to: "2026-12-01T06:00:00.000Z",
            timeZone: "America/Mexico_City",
            totalIncomeInCents: 0,
            totalExpensesInCents: 0,
            netInCents: 0,
            reimbursementsInCents: 0,
            cashLoansInCents: 0,
            loanRepaymentsInCents: 0,
            netAfterReimbursementsInCents: 0,
            netCashInCents: 0,
            byCategory: [],
            byAccount: [],
            byPerson: [],
            cardPayments: { totalInCents: 0, payments: [] },
            cards: [],
        });
    }, CLOCK);
});

void test("R2: sin mes usa el mes en curso del reloj y mes=MM el de ese numero en el anio en curso", async () => {
    await withEntities(
        async (app) => {
            const ana = await app.actor();
            assert.equal(data(await monthly(app, ana)).month, "2026-12");
            assert.equal(data(await monthly(app, ana, "mes=3")).month, "2026-03");
            assert.equal(data(await monthly(app, ana, "mes=02")).month, "2026-02");
            const leap = data(await monthly(app, ana, "mes=2028-02"));
            assert.equal(leap.to, "2028-03-01T06:00:00.000Z");
        },
        { now: () => new Date("2026-12-01T06:00:00Z") },
    );
});

void test("R2/R13: mes invalido, con relleno o repetido responde 400 invalid_request", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        for (const query of [
            "mes=2026-13",
            "mes=2026-1",
            "mes=abc",
            "mes=0",
            "mes=13",
            "mes=2026-11&mes=2026-10",
            "mes=",
            "mes=20261",
        ]) {
            const reply = await monthly(app, ana, query);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request", query);
        }
    }, CLOCK);
});

void test("R13: solo aceptan mes y grupo; from, to, dias y desconocidos responden 400", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        for (const query of [
            "from=2026-11-01T00:00:00Z",
            "to=2026-12-01T00:00:00Z",
            "dias=30",
            "page=1",
            "otro=1",
            "grupo=no-es-uuid",
            "grupo=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa&grupo=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        ]) {
            const reply = await monthly(app, ana, query);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request", query);
        }
    }, CLOCK);
});

void test("R1/R13: sin sesion responde 401 incluso con una consulta invalida", async () => {
    await withEntities(async (app) => {
        assert.equal((await monthly(app)).status, 401);
        assert.equal((await monthly(app, undefined, "mes=abc")).status, 401);
        assert.equal((await monthly(app, undefined, "otro=1")).status, 401);
    }, CLOCK);
});

void test("R13: otros metodos dan 405 con Allow: GET, HEAD y HEAD responde 200 sin cuerpo", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const reply = await app.call(method, PATH, ana, method === "DELETE" ? undefined : {});
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "GET, HEAD");
            assert.equal(errorCode(reply), "method_not_allowed");
        }
        const head = await fetch(`${app.baseURL}${PATH}`, {
            method: "HEAD",
            headers: { authorization: `Bearer ${ana.token}` },
        });
        assert.equal(head.status, 200);
        assert.equal(await head.text(), "");
    }, CLOCK);
});

void test("R13: no existen /reportes/mensual/:id ni /reports/monthly", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        for (const path of [`${PATH}/2026-11`, `${PATH}/abc`, "/api/v1/reports/monthly", "/api/v1/reportes/monthly"]) {
            const reply = await app.call("GET", path, ana);
            assert.equal(reply.status, 404, path);
        }
    }, CLOCK);
});

void test("R10/R13: mas hechos que el tope responde 422 unprocessable_entity", async () => {
    await withEntities(
        async (app) => {
            const ana = await app.actor();
            const account = await addAccount(app.repos, { userId: ana.user.id });
            await addMovement(app.repos, account.id, { amountInCents: 100 });
            assert.equal((await monthly(app, ana, "mes=2026-11")).status, 200);
            await addMovement(app.repos, account.id, { amountInCents: 200 });
            const reply = await monthly(app, ana, "mes=2026-11");
            assert.equal(reply.status, 422);
            assert.equal(errorCode(reply), "unprocessable_entity");
        },
        { ...CLOCK, reportMaxFacts: 1 },
    );
});

void test("R12: lector global, administrador global y otro usuario reciben 200 con solo lo propio", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        await seedOwn(app, w.ana);
        for (const who of [w.lector, w.adminGlobal, w.ajeno, w.beto]) {
            const reply = await monthly(app, who, "mes=2026-11");
            assert.equal(reply.status, 200);
            assert.equal(data(reply).totalExpensesInCents, 0);
            assert.deepEqual(data(reply).byAccount, []);
            assert.deepEqual(data(reply).cards, []);
        }
        const own = await addAccount(app.repos, { userId: w.adminGlobal.user.id, name: "Admin" });
        await addMovement(app.repos, own.id, { amountInCents: 9 });
        assert.equal(data(await monthly(app, w.adminGlobal, "mes=2026-11")).totalExpensesInCents, 9);
    }, CLOCK);
});

void test("R6/R12: con grupo agrega byPerson del hogar sin alterar las cifras personales y respeta la autorizacion", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        await seedOwn(app, w.ana);
        await w.spend({
            amountInCents: 3_000,
            shares: [
                [w.ana, 1_000],
                [w.beto, 1_500],
            ],
        });
        const without = data(await monthly(app, w.ana, "mes=2026-11"));
        const reply = await monthly(app, w.ana, `mes=2026-11&grupo=${w.group.id}`);
        assert.equal(reply.status, 200);
        const withGroup = data(reply);
        assert.deepEqual(
            withGroup.byPerson,
            [
                { userId: w.ana.user.id, paidInCents: 3_000, owedInCents: 1_500 },
                { userId: w.beto.user.id, paidInCents: 0, owedInCents: 1_500 },
            ].sort((a, b) => (a.userId < b.userId ? -1 : 1)),
        );
        assert.deepEqual({ ...withGroup, byPerson: [] }, without);

        assert.equal((await monthly(app, w.beto, `grupo=${w.group.id}`)).status, 200);
        assert.equal((await monthly(app, w.lector, `grupo=${w.group.id}`)).status, 200);
        assert.equal((await monthly(app, w.adminGlobal, `grupo=${w.group.id}`)).status, 200);
        const foreign = await monthly(app, w.ajeno, `grupo=${w.group.id}`);
        assert.equal(foreign.status, 403);
        const missing = await monthly(app, w.adminGlobal, "grupo=cccccccc-cccc-4ccc-8ccc-cccccccccccc");
        assert.equal(missing.status, 404);
        const other = await monthly(app, w.ajeno, "grupo=cccccccc-cccc-4ccc-8ccc-cccccccccccc");
        assert.equal(other.status, 403);
        assert.deepEqual((await monthly(app, w.adminGlobal, `mes=2026-11&grupo=${w.group.id}`)).body.data, {
            ...data(await monthly(app, w.adminGlobal, "mes=2026-11")),
            byPerson: withGroup.byPerson,
        });
    }, CLOCK);
});

void test("R8: cards coincide con GET /cuentas/:id/resumen en saldo y deuda a plazos", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const card = await addAccount(app.repos, { userId: ana.user.id, name: "Visa", type: AccountType.CREDIT });
        const created = await app.call("POST", "/api/v1/compras-plazos", ana, {
            accountId: card.id,
            description: "Laptop",
            totalAmountInCents: 6_000,
            totalInstallments: 6,
            monthlyPaymentInCents: 1_000,
        });
        assert.equal(created.status, 201);
        const summary = await app.call("GET", `/api/v1/cuentas/${card.id}/resumen`, ana);
        const [row] = data(await monthly(app, ana, "mes=2026-11")).cards as Body[];
        for (const key of ["balanceInCents", "installmentDebtInCents", "totalDebtInCents", "creditLimitInCents"]) {
            assert.equal(row[key], summary.body[key], key);
        }
        assert.equal(row.installmentDebtInCents, 6_000);
    }, CLOCK);
});
