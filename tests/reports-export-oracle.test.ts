import { test } from "node:test";
import assert from "node:assert/strict";
import { withEntities } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { DEFAULT_WINDOW, cents, factsOf, json, money, rowsOf, seedRichHousehold } from "./support/export-oracle.js";
import { readPdfText, readXlsx } from "./support/export-readers.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import type { ReportsHttpWorld } from "./support/reports-http.js";

const NOW = new Date("2026-11-24T18:00:00Z");

const withWorld = (run: (w: ReportsHttpWorld) => Promise<void>) =>
    withEntities(async (app) => run(await reportsHttpWorld(app)), { now: () => NOW });

async function reports(w: ReportsHttpWorld, query: string) {
    const [balance, distribution, budget, analytics] = await Promise.all(
        ["balance", "distribucion-gastos", "gasto-vs-presupuesto", "analitica"].map((name) => json(w, name, query)),
    );
    return { balance, distribution, budget, analytics };
}

const list = (value: unknown): Body[] => value as Body[];

void test("R2/R5: cada hoja del .xlsx coincide con las respuestas JSON de la misma ventana", () =>
    withWorld(async (w) => {
        await seedRichHousehold(w);
        const data = await reports(w, DEFAULT_WINDOW);
        const file = readXlsx((await w.download("excel", w.ana, DEFAULT_WINDOW)).bytes);
        const names = new Map([
            [w.ana.user.id, "Ana Pérez"],
            [w.beto.user.id, "Beto Núñez"],
            [w.lector.user.id, "Lía Ñandú"],
        ]);

        const balance = data.balance;
        const household = balance.household as Body;
        const balanceRows = rowsOf(file.sheet("Balance"), "Saldo neto por miembro").slice(1);
        const members = list(household.members);
        assert.equal(balanceRows.length, members.length);
        members.forEach((member, index) => {
            const row = balanceRows[index];
            assert.equal(row[0]?.value, names.get(String(member.userId)));
            assert.equal(row[1]?.value, member.userId);
            assert.equal(cents(row[2]), member.netInCents);
            const net = Number(member.netInCents);
            assert.equal(row[3]?.value, net > 0 ? "Le deben" : net < 0 ? "Debe" : "Saldado");
        });
        const balanceFacts = factsOf(file.sheet("Balance"));
        const period = balance.period as Body;
        assert.equal(balanceFacts.get("Gastos")?.value, period.expenseCount);
        assert.equal(cents(balanceFacts.get("Importe de los gastos")), period.expensesInCents);
        assert.equal(cents(balanceFacts.get("Total adeudado entre miembros")), household.totalOwedInCents);

        const distribution = data.distribution.household as Body;
        const distributionSheet = file.sheet("Distribución");
        const categoryRows = rowsOf(distributionSheet, "Por categoría").slice(1);
        const byCategory = list(distribution.byCategory);
        assert.equal(categoryRows.length, byCategory.length + 1);
        byCategory.forEach((category, index) => {
            const row = categoryRows[index];
            assert.deepEqual(
                [row[0]?.value, row[1]?.value, cents(row[2]), row[3]?.value],
                [category.categoryName, category.count, category.totalInCents, category.percent],
            );
        });
        const totalRow = categoryRows[byCategory.length];
        assert.deepEqual(
            [totalRow[0]?.value, totalRow[1]?.value, cents(totalRow[2])],
            ["Total", distribution.expenseCount, distribution.totalInCents],
        );
        const personRows = rowsOf(distributionSheet, "Por persona").slice(1);
        list(distribution.byPerson).forEach((person, index) => {
            const row = personRows[index];
            assert.deepEqual(
                [row[0]?.value, row[1]?.value, cents(row[2]), cents(row[3])],
                [names.get(String(person.userId)), person.userId, person.paidInCents, person.owedInCents],
            );
        });

        const budget = data.budget;
        const budgetSheet = file.sheet("Presupuesto");
        const budgetRows = rowsOf(budgetSheet, "Presupuestos del periodo").slice(1);
        const rows = list(budget.rows);
        assert.ok(rows.length > 0);
        rows.forEach((row, index) => {
            const cell = budgetRows[index];
            assert.deepEqual(
                [
                    cell[0]?.value,
                    cents(cell[3]),
                    cents(cell[4]),
                    cents(cell[5]),
                    cents(cell[6]),
                    cell[7]?.value,
                    cell[8]?.value,
                ],
                [
                    row.categoryName,
                    row.limitInCents,
                    row.consumedInCents,
                    row.remainingInCents,
                    row.deviationInCents,
                    row.usedPercent,
                    row.exceeded ? "Sí" : "No",
                ],
            );
        });
        const totals = budget.totals as Body;
        const footer = budgetRows[rows.length];
        assert.deepEqual(
            [footer[0]?.value, cents(footer[3]), cents(footer[4]), cents(footer[6]), footer[7]?.value],
            ["Total", totals.limitInCents, totals.consumedInCents, totals.deviationInCents, totals.usedPercent],
        );
        const unbudgeted = list(budget.unbudgeted);
        assert.ok(unbudgeted.length > 0);
        rowsOf(budgetSheet, "Sin presupuesto")
            .slice(1)
            .forEach((row, index) => {
                assert.deepEqual(
                    [row[0]?.value, cents(row[1])],
                    [unbudgeted[index].categoryName, unbudgeted[index].spentInCents],
                );
            });

        const analytics = data.analytics;
        const analyticsSheet = file.sheet("Analítica");
        const seriesRows = rowsOf(analyticsSheet, "Serie mensual").slice(1);
        const series = list(analytics.series);
        assert.equal(seriesRows.length, 6);
        series.forEach((item, index) => {
            const row = seriesRows[index];
            assert.deepEqual(
                [row[0]?.value, row[1]?.value, row[2]?.value, cents(row[3]), cents(row[4]), row[5]?.value ?? null],
                [
                    item.month,
                    item.complete ? "Sí" : "No",
                    item.expenseCount,
                    item.totalInCents,
                    item.averageExpenseInCents,
                    item.changePercent,
                ],
            );
        });
        const summary = analytics.summary as Body;
        const facts = [...factsOf(analyticsSheet)];
        const summaryFacts = new Map(facts.slice(0, 9));
        assert.equal(cents(summaryFacts.get("Total")), summary.totalInCents);
        assert.equal(summaryFacts.get("Gastos")?.value, summary.expenseCount);
        assert.equal(cents(summaryFacts.get("Promedio mensual")), summary.averageMonthlyInCents);
        assert.equal(cents(summaryFacts.get("Mediana mensual")), summary.medianMonthlyInCents);
        const highest = summary.highestMonth as Body;
        assert.equal(summaryFacts.get("Mes más alto")?.value, highest.month);
        assert.equal(cents(summaryFacts.get("Total del mes más alto")), highest.totalInCents);
        const expense = summary.expense as Body;
        const all = factsOf(analyticsSheet);
        assert.equal(cents(all.get("p50")), expense.p50InCents);
        assert.equal(cents(all.get("p90")), expense.p90InCents);
        assert.equal(cents(all.get("Máximo")), expense.maxInCents);
        const trend = analytics.trend as Body;
        assert.equal(all.get("Puntos")?.value, trend.points);
        const memberRows = rowsOf(analyticsSheet, "Comparativa por miembro").slice(1);
        list(analytics.members).forEach((member, index) => {
            const row = memberRows[index];
            assert.deepEqual(
                [
                    row[0]?.value,
                    row[1]?.value,
                    cents(row[2]),
                    cents(row[3]),
                    cents(row[4]),
                    row[5]?.value,
                    row[6]?.value,
                    row[7]?.value,
                ],
                [
                    names.get(String(member.userId)),
                    member.userId,
                    member.paidInCents,
                    member.owedInCents,
                    member.balanceInCents,
                    member.paidPercent,
                    member.owedPercent,
                    member.expenseCount,
                ],
            );
            const paid = member.paidByMonthInCents as number[];
            const owed = member.owedByMonthInCents as number[];
            paid.forEach((value, month) => {
                assert.equal(cents(row[9 + month * 2]), value);
                assert.equal(cents(row[10 + month * 2]), owed[month]);
            });
        });

        const debts = analytics.debts as Body;
        const debtSheet = file.sheet("Deudas");
        const nodeRows = rowsOf(debtSheet, "Saldo neto por miembro").slice(1);
        list(debts.nodes).forEach((node, index) => {
            assert.deepEqual([nodeRows[index][1]?.value, cents(nodeRows[index][2])], [node.userId, node.netInCents]);
        });
        const edgeRows = rowsOf(debtSheet, "Pagos mínimos para saldar").slice(1);
        const edges = list(debts.edges);
        assert.equal(edges.length, 2);
        edges.forEach((edge, index) => {
            assert.deepEqual(
                [edgeRows[index][0]?.value, edgeRows[index][1]?.value, cents(edgeRows[index][2])],
                [names.get(String(edge.debtorId)), names.get(String(edge.creditorId)), edge.amountInCents],
            );
        });
        const debtFacts = factsOf(debtSheet);
        assert.equal(cents(debtFacts.get("Total a transferir")), debts.totalTransferInCents);
        assert.equal(debtFacts.get("Número de pagos")?.value, debts.transferCount);
    }));

void test("R4: el gasto total es el mismo número en resumen, distribución, balance y analítica", () =>
    withWorld(async (w) => {
        await seedRichHousehold(w);
        const data = await reports(w, DEFAULT_WINDOW);
        const total = (data.distribution.household as Body).totalInCents;
        assert.equal((data.balance.period as Body).expensesInCents, total);
        assert.equal((data.analytics.summary as Body).totalInCents, total);
        assert.equal(total, 300_000 + 120_050 + 50_099);
        const file = readXlsx((await w.download("excel", w.ana)).bytes);
        assert.equal(cents(factsOf(file.sheet("Resumen")).get("Gasto total")), total);
        assert.equal(cents(factsOf(file.sheet("Balance")).get("Importe de los gastos")), total);
        assert.equal(cents(factsOf(file.sheet("Analítica")).get("Total")), total);
        const distributionTotal = rowsOf(file.sheet("Distribución"), "Por categoría")
            .slice(1)
            .find((row) => row[0]?.value === "Total");
        assert.equal(cents(distributionTotal?.[2]), total);
    }));

void test("R5: el resumen reúne analítica, balance, presupuesto y deudas", () =>
    withWorld(async (w) => {
        await seedRichHousehold(w);
        const data = await reports(w, DEFAULT_WINDOW);
        const facts = factsOf(readXlsx((await w.download("excel", w.ana)).bytes).sheet("Resumen"));
        const budgetTotals = data.budget.totals as Body;
        const debts = data.analytics.debts as Body;
        const summary = data.analytics.summary as Body;
        assert.equal(facts.get("Hogar")?.value, "Casa");
        assert.equal(facts.get("Periodo")?.value, "01/06/2026 al 30/11/2026");
        assert.equal(facts.get("Generado")?.value, "24/11/2026 12:00 (America/Mexico_City)");
        assert.equal(facts.get("Número de gastos")?.value, summary.expenseCount);
        assert.equal(cents(facts.get("Promedio mensual")), summary.averageMonthlyInCents);
        assert.equal(
            cents(facts.get("Total adeudado entre miembros")),
            (data.balance.household as Body).totalOwedInCents,
        );
        assert.equal(cents(facts.get("Presupuesto: límite")), budgetTotals.limitInCents);
        assert.equal(cents(facts.get("Presupuesto: consumido")), budgetTotals.consumedInCents);
        assert.equal(cents(facts.get("Presupuesto: desvío")), budgetTotals.deviationInCents);
        assert.equal(facts.get("Presupuesto: % usado")?.value, budgetTotals.usedPercent);
        assert.equal(facts.get("Pagos para saldar")?.value, debts.transferCount);
        assert.equal(cents(facts.get("Monto total de los pagos")), debts.totalTransferInCents);
    }));

void test("R2/R6: el PDF contiene los importes, categorías, meses y pagos de las respuestas JSON", () =>
    withWorld(async (w) => {
        await seedRichHousehold(w);
        const data = await reports(w, DEFAULT_WINDOW);
        const pdf = readPdfText((await w.download("pdf", w.ana, DEFAULT_WINDOW)).bytes);
        const names = new Map([
            [w.ana.user.id, "Ana Pérez"],
            [w.beto.user.id, "Beto Núñez"],
            [w.lector.user.id, "Lía Ñandú"],
        ]);
        const has = (text: string): void => {
            assert.ok(pdf.lines.includes(text), `falta «${text}»`);
        };
        for (const member of list((data.balance.household as Body).members)) {
            has(money(Number(member.netInCents)));
            has(String(names.get(String(member.userId))));
        }
        const distribution = data.distribution.household as Body;
        has(money(Number(distribution.totalInCents)));
        for (const category of list(distribution.byCategory)) {
            has(String(category.categoryName));
            has(money(Number(category.totalInCents)));
            has(`${Number(category.percent).toFixed(2)}%`);
        }
        for (const person of list(distribution.byPerson)) {
            has(money(Number(person.paidInCents)));
            has(money(Number(person.owedInCents)));
        }
        for (const row of list(data.budget.rows)) {
            has(String(row.categoryName));
            has(money(Number(row.limitInCents)));
            has(money(Number(row.consumedInCents)));
            has(`${Number(row.usedPercent).toFixed(2)}%`);
        }
        for (const row of list(data.budget.unbudgeted)) has(money(Number(row.spentInCents)));
        const monthNames = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
        for (const row of list(data.analytics.series)) {
            const [year, month] = String(row.month).split("-");
            has(`${monthNames[Number(month) - 1]} ${year}`);
            has(money(Number(row.totalInCents)));
        }
        const debts = data.analytics.debts as Body;
        for (const edge of list(debts.edges)) {
            has(
                `- ${String(names.get(String(edge.debtorId)))} paga ${money(Number(edge.amountInCents))} a ${String(names.get(String(edge.creditorId)))}`,
            );
        }
        has(money(Number(debts.totalTransferInCents)));
        for (const section of [
            "Resumen ejecutivo",
            "Balance del hogar",
            "Distribución del gasto",
            "Gasto contra presupuesto",
            "Analítica del gasto",
            "Deudas netas simplificadas",
        ])
            has(section);
    }));

void test("R2: sin filtros el archivo es igual al de la ventana de 6 meses explícita; mes y rango igual a su filtro", () =>
    withWorld(async (w) => {
        await seedRichHousehold(w);
        const implicit = await w.download("pdf", w.ana);
        const explicit = await w.download("pdf", w.ana, DEFAULT_WINDOW);
        assert.deepEqual(implicit.bytes, explicit.bytes);
        assert.deepEqual(
            readXlsx((await w.download("excel", w.ana)).bytes).sheets,
            readXlsx((await w.download("excel", w.ana, DEFAULT_WINDOW)).bytes).sheets,
        );
        const month = readXlsx((await w.download("excel", w.ana, "mes=2026-10")).bytes);
        const data = await reports(w, "mes=2026-10");
        assert.equal(
            cents(factsOf(month.sheet("Resumen")).get("Gasto total")),
            (data.analytics.summary as Body).totalInCents,
        );
        assert.equal(
            cents(factsOf(month.sheet("Balance")).get("Importe de los gastos")),
            (data.balance.period as Body).expensesInCents,
        );
        assert.equal(rowsOf(month.sheet("Analítica"), "Serie mensual").slice(1).length, 1);
    }));

void test("R5: un hogar con la deuda saldada muestra Hogar saldado y ninguna arista", () =>
    withWorld(async (w) => {
        await w.spend({ amountInCents: 1000 });
        const file = readXlsx((await w.download("excel", w.ana)).bytes);
        const debts = file.sheet("Deudas");
        assert.ok(debts.rows.some((row) => row[0]?.value === "Hogar saldado"));
        assert.ok(!debts.rows.some((row) => row[0]?.value === "Deudor"));
        const pdf = readPdfText((await w.download("pdf", w.ana)).bytes);
        assert.ok(pdf.lines.includes("Hogar saldado"));
        assert.ok(!pdf.lines.some((line) => line.includes(" paga ")));
    }));
