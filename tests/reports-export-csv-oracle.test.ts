import { test } from "node:test";
import assert from "node:assert/strict";
import { csvFacts, csvTable, readCsv } from "./support/csv-reader.js";
import { withEntities } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { DEFAULT_WINDOW, json, seedRichHousehold } from "./support/export-oracle.js";
import { readXlsx } from "./support/export-readers.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import type { ReportsHttpWorld } from "./support/reports-http.js";

const NOW = new Date("2026-11-24T18:00:00Z");

const withWorld = (run: (w: ReportsHttpWorld) => Promise<void>) =>
    withEntities(async (app) => run(await reportsHttpWorld(app)), { now: () => NOW });

const list = (value: unknown): Body[] => value as Body[];
const trimmed = <T>(row: T[]): T[] => {
    const copy = [...row];
    while (copy.length > 0 && copy[copy.length - 1] === "") copy.pop();
    return copy;
};
const centsOf = (pesos: string): number => Math.round(Number(pesos) * 100);

void test("R5/R10: CSV, xlsx y JSON de la misma ventana coinciden cifra a cifra", () =>
    withWorld(async (w) => {
        await seedRichHousehold(w);
        const csv = readCsv((await w.download("csv", w.ana, DEFAULT_WINDOW)).bytes);
        const xlsx = readXlsx((await w.download("excel", w.ana, DEFAULT_WINDOW)).bytes);

        const dataRows = csv.filter((row) => !(row.length === 1 && row[0] === "")).map(trimmed);
        let cursor = 0;
        for (const sheet of xlsx.sheets) {
            for (const row of sheet.rows) {
                if (row.length === 0) continue;
                const expected = trimmed(Array.from(row, (cell) => cell?.value ?? ""));
                const found = dataRows.findIndex(
                    (candidate, index) =>
                        index >= cursor &&
                        candidate.length === expected.length &&
                        candidate.every((value, column) => {
                            const wanted = expected[column];
                            if (typeof wanted === "number") return Math.abs(Number(value) - wanted) < 0.0051;
                            return value === wanted;
                        }),
                );
                assert.ok(found >= 0, `${sheet.name}: fila sin equivalente en el CSV ${JSON.stringify(expected)}`);
                cursor = found + 1;
            }
        }

        const [balance, distribution, budget, analytics] = await Promise.all(
            ["balance", "distribucion-gastos", "gasto-vs-presupuesto", "analitica"].map((name) =>
                json(w, name, DEFAULT_WINDOW),
            ),
        );
        const facts = csvFacts(csv);
        const household = balance.household as Body;
        const members = list(household.members);
        const memberRows = csvTable(csv, "Miembro");
        assert.deepEqual(
            memberRows.slice(0, members.length).map((row) => [row[1], centsOf(row[2])]),
            members.map((member) => [member.userId, member.netInCents]),
        );
        assert.equal(centsOf(facts.get("Total adeudado entre miembros") ?? ""), household.totalOwedInCents);
        const summary = analytics.summary as Body;
        assert.equal(centsOf(facts.get("Gasto total") ?? ""), summary.totalInCents);
        assert.equal(facts.get("Número de gastos"), String(summary.expenseCount));
        const categories = list((distribution.household as Body).byCategory);
        const categoryRows = csvTable(csv, "Categoría").slice(0, categories.length);
        assert.deepEqual(
            categoryRows.map((row) => [row[0], Number(row[1]), centsOf(row[2])]),
            categories.map((category) => [category.categoryName, category.count, category.totalInCents]),
        );
        const totals = budget.totals as Body;
        assert.equal(centsOf(facts.get("Presupuesto: límite") ?? ""), totals.limitInCents);
        assert.equal(centsOf(facts.get("Presupuesto: consumido") ?? ""), totals.consumedInCents);
    }));

void test("R5: un hogar saldado y sin gastos produce solo la nota y cifras en cero", () =>
    withWorld(async (w) => {
        const csv = readCsv((await w.download("export-csv", w.ana)).bytes);
        assert.ok(csv.some((row) => row[0] === "Sin datos en el periodo"));
        assert.equal(csvFacts(csv).get("Gasto total"), "0.00");
    }));
