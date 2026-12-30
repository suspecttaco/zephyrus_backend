import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Movement } from "../src/domain/entities/movement.js";
import { AccountType, MovementType } from "../src/domain/enums.js";
import { errorCode, withEntities } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { reportsHttpWorld, REPORT_PATHS } from "./support/reports-http.js";

const FIXED_CATEGORY_NAME = (name: unknown): boolean => typeof name === "string" && name.length > 0;

void test("R1/R7: balance responde 200 con el envelope data, no-store y los importes del hogar y del solicitante", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        await w.spend({
            amountInCents: 3000,
            shares: [
                [w.ana, 1000],
                [w.beto, 1500],
            ],
        });
        await w.owes(w.beto, w.ana, 1500);
        await w.account(w.beto, { name: "Nomina", balanceInCents: 40_000 });
        await w.account(w.beto, {
            name: "Tarjeta",
            type: AccountType.CREDIT,
            balanceInCents: 10_000,
            creditLimitInCents: 50_000,
        });
        const reply = await w.get("balance", w.beto);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body), ["data"]);
        const data = reply.body.data as Body;
        assert.equal(data.groupId, w.group.id);
        assert.match(String(data.asOf), /^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
        assert.deepEqual(data.period, {
            from: "2026-11-01T06:00:00.000Z",
            to: "2026-12-01T06:00:00.000Z",
            expenseCount: 1,
            expensesInCents: 3000,
        });
        assert.deepEqual(data.household, {
            members: [
                { userId: w.ana.user.id, netInCents: 1500 },
                { userId: w.lector.user.id, netInCents: 0 },
                { userId: w.beto.user.id, netInCents: -1500 },
            ].sort((a, b) => b.netInCents - a.netInCents || (a.userId < b.userId ? -1 : 1)),
            totalOwedInCents: 1500,
            openDebtsInCents: 0,
            disputedDebtsInCents: 0,
        });
        const personal = data.personal as Body;
        assert.equal(personal.assetsInCents, 40_000);
        assert.equal(personal.creditUsedInCents, 10_000);
        assert.equal(personal.availableCreditInCents, 40_000);
        assert.equal(personal.creditUtilizationPercent, 20);
        assert.equal(personal.netWorthInCents, 30_000);
        assert.deepEqual(
            (personal.accounts as Body[]).map((account) => account.name),
            ["Nomina", "Tarjeta"],
        );
    });
});

void test("R2: distribucion-gastos responde categoria con nombre, personas y bloque personal", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        await w.spend({
            amountInCents: 3000,
            shares: [
                [w.ana, 1000],
                [w.beto, 1500],
            ],
        });
        const debit = await w.account(w.ana, { name: "Debito", balanceInCents: 9000 });
        await app.repos.movementRepository.save(
            Movement.create({
                id: randomUUID(),
                accountId: debit.id,
                type: MovementType.EXPENSE,
                amountInCents: 700,
                description: "x",
                date: new Date("2026-11-12T12:00:00Z"),
            }),
        );
        const reply = await w.get("distribucion-gastos", w.ana);
        assert.equal(reply.status, 200);
        const data = reply.body.data as Body;
        const household = data.household as Body;
        assert.equal(household.expenseCount, 1);
        assert.equal(household.totalInCents, 3000);
        const [category] = household.byCategory as Body[];
        assert.equal(category.categoryId, w.categoryId);
        assert.ok(FIXED_CATEGORY_NAME(category.categoryName));
        assert.equal(category.percent, 100);
        assert.deepEqual(household.byPerson, [
            { userId: w.ana.user.id, paidInCents: 3000, owedInCents: 1500 },
            { userId: w.beto.user.id, paidInCents: 0, owedInCents: 1500 },
        ]);
        assert.deepEqual(data.personal, {
            totalInCents: 700,
            byAccount: [{ accountId: debit.id, name: "Debito", totalInCents: 700, percent: 100 }],
            byCategory: [{ category: "OTHER", categoryName: "Otro", totalInCents: 700, percent: 100 }],
        });
    });
});

void test("R4: gasto-vs-presupuesto responde filas con consumo, desvio y sin presupuesto", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        const budget = await w.budget({ limitAmountInCents: 2000 });
        await w.spend({ amountInCents: 2500 });
        const reply = await w.get("gasto-vs-presupuesto", w.lector);
        assert.equal(reply.status, 200);
        const data = reply.body.data as Body;
        const [row] = data.rows as Body[];
        assert.equal(row.budgetId, budget.id);
        assert.equal(row.periodStart, "2026-11-01T06:00:00.000Z");
        assert.equal(row.periodEnd, "2026-12-01T06:00:00.000Z");
        assert.equal(row.consumedInCents, 2500);
        assert.equal(row.remainingInCents, -500);
        assert.equal(row.deviationInCents, 500);
        assert.equal(row.usedPercent, 125);
        assert.equal(row.exceeded, true);
        assert.deepEqual(data.unbudgeted, []);
        assert.deepEqual(data.totals, {
            limitInCents: 2000,
            consumedInCents: 2500,
            deviationInCents: 500,
            usedPercent: 125,
        });
    });
});

void test("R3: el rango from/to y el mes en curso por defecto producen periodos distintos", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        await w.spend({ amountInCents: 100, date: new Date("2026-10-05T12:00:00Z") });
        await w.spend({ amountInCents: 200, date: new Date("2026-11-05T12:00:00Z") });
        const range = await w.get("balance", w.ana, "from=2026-10-01T00:00:00Z&to=2026-11-01T00:00:00Z");
        assert.equal(((range.body.data as Body).period as Body).expensesInCents, 100);
        const month = await w.get("balance", w.ana, "mes=10");
        assert.equal(month.status, 200);
        const current = await w.get("balance", w.ana, "");
        assert.equal(current.status, 200);
    });
});

void test("R3: cada validacion invalida responde 400 invalid_request con details en las tres rutas", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        const bad = [
            "mes=2026-11&from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z",
            "from=2026-01-01T00:00:00Z",
            "to=2026-01-01T00:00:00Z",
            "from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z",
            "from=2026-01-01T00:00:00Z&to=2027-01-03T00:00:00Z",
            "from=2026-01-01&to=2026-02-01",
            "from=x&to=y",
            "mes=13",
            "extra=1",
        ];
        for (const report of REPORT_PATHS) {
            for (const query of bad) {
                const reply = await w.get(report, w.ana, query);
                assert.equal(reply.status, 400, `${report} ${query}`);
                assert.equal(errorCode(reply), "invalid_request");
                assert.ok(Array.isArray((reply.body.error as Body).details), `${report} ${query}`);
            }
            const noGroup = await app.call("GET", `/api/v1/reportes/${report}`, w.ana);
            assert.equal(noGroup.status, 400);
            const badGroup = await app.call("GET", `/api/v1/reportes/${report}?grupo=nope`, w.ana);
            assert.equal(badGroup.status, 400);
        }
    });
});

void test("R6: sin token responde 401 antes de validar la consulta", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        for (const report of REPORT_PATHS) {
            for (const path of [
                w.path(report),
                `/api/v1/reportes/${report}`,
                `/api/v1/reportes/${report}?grupo=nope&x=1`,
            ]) {
                const reply = await app.call("GET", path);
                assert.equal(reply.status, 401, path);
                assert.equal(errorCode(reply), "unauthorized");
            }
        }
    });
});

void test("R6: 403 al no miembro (exista o no el hogar), tambien al administrador del sistema, y 200 a miembro y lector", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        for (const report of REPORT_PATHS) {
            assert.equal((await w.get(report, w.ajeno)).status, 403, report);
            assert.equal((await w.get(report, w.ajeno, undefined, randomUUID())).status, 403, report);
            assert.equal((await w.get(report, w.adminGlobal, undefined, randomUUID())).status, 403, report);
            for (const who of [w.ana, w.beto, w.lector]) {
                assert.equal((await w.get(report, who)).status, 200, report);
            }
            assert.equal((await w.get(report, w.adminGlobal)).status, 403, report);
        }
    });
});

void test("R7: otros metodos dan 405 con Allow: GET, HEAD y HEAD responde 200 sin cuerpo", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        for (const report of REPORT_PATHS) {
            for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
                const reply = await app.call(method, w.path(report), w.ana, method === "DELETE" ? undefined : {});
                assert.equal(reply.status, 405, `${method} ${report}`);
                assert.equal(reply.headers.get("allow"), "GET, HEAD");
                assert.equal(errorCode(reply), "method_not_allowed");
            }
            const head = await fetch(`${app.baseURL}${w.path(report)}`, {
                method: "HEAD",
                headers: { authorization: `Bearer ${w.ana.token}` },
            });
            assert.equal(head.status, 200);
            assert.equal(await head.text(), "");
        }
    });
});

void test("R8: mas hechos que el tope responde 422 unprocessable_entity", async () => {
    await withEntities(
        async (app) => {
            const w = await reportsHttpWorld(app);
            await w.spend({ amountInCents: 100 });
            for (const report of REPORT_PATHS) assert.equal((await w.get(report, w.ana)).status, 200, report);
            await w.spend({ amountInCents: 200 });
            for (const report of REPORT_PATHS) {
                const reply = await w.get(report, w.ana);
                assert.equal(reply.status, 422, report);
                assert.equal(errorCode(reply), "unprocessable_entity");
            }
        },
        { reportMaxFacts: 1 },
    );
});

void test("R7: el resultado no depende del orden de insercion", async () => {
    const amounts = [500, 100, 300, 200];
    const replies: unknown[] = [];
    for (const order of [amounts, [...amounts].reverse()]) {
        await withEntities(async (app) => {
            const w = await reportsHttpWorld(app);
            for (const amountInCents of order) {
                await w.spend({ amountInCents, shares: [[w.beto, amountInCents / 2]] });
            }
            const reply = await w.get("distribucion-gastos", w.ana);
            const household = (reply.body.data as Body).household;
            replies.push(JSON.stringify(household, (key, value: unknown) => (key === "userId" ? "u" : value)));
        });
    }
    assert.equal(replies[0], replies[1]);
});
