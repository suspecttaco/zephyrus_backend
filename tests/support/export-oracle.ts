import { ExpenseCategory } from "../../src/domain/entities/expense-category.js";
import { randomUUID } from "node:crypto";
import type { Body } from "./entities-support.js";
import type { XlsxCell, XlsxSheet } from "./export-readers.js";
import { addExpense, addShare } from "./report-facts.js";
import type { ReportsHttpWorld } from "./reports-http.js";

export const DEFAULT_WINDOW = "from=2026-06-01T06:00:00.000Z&to=2026-12-01T06:00:00.000Z";

// Formateo independiente del que usa el generador: es el oráculo del texto del PDF.
export function money(cents: number): string {
    const text = (Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 });
    return `${cents < 0 ? "-" : ""}$${text}`;
}

export const cents = (cell: XlsxCell | null | undefined): number => Math.round(Number(cell?.value) * 100);

export function rowsOf(sheet: XlsxSheet, header: string): (XlsxCell | null)[][] {
    const start = sheet.rows.findIndex((row) => row[0]?.value === header);
    if (start < 0) throw new Error(`${sheet.name}: sin tabla ${header}`);
    const rows: (XlsxCell | null)[][] = [];
    for (let index = start + 1; index < sheet.rows.length && sheet.rows[index].length > 0; index += 1) {
        rows.push(sheet.rows[index]);
    }
    return rows;
}

export function factsOf(sheet: XlsxSheet): Map<string, XlsxCell | null> {
    return new Map(
        sheet.rows.filter((row) => row.length === 2 && row[0]).map((row) => [String(row[0]?.value), row[1]]),
    );
}

export async function newCategory(w: ReportsHttpWorld, name: string): Promise<string> {
    const id = randomUUID();
    const now = new Date("2026-01-01T00:00:00Z");
    await w.app.repos.expenseCategoryRepository.save(
        ExpenseCategory.restore({ id, name, createdAt: now, updatedAt: now }),
    );
    return id;
}

// Cubre todas las tablas del documento: sin datos en varias categorías, meses y deudas las comparaciones serían vacías.
export async function seedRichHousehold(w: ReportsHttpWorld): Promise<{ transportId: string }> {
    await w.rename(w.ana, "Ana Pérez");
    await w.rename(w.beto, "Beto Núñez");
    await w.rename(w.lector, "Lía Ñandú");
    const transportId = await newCategory(w, "Transporte público");
    const { repos } = w.app;
    const base = { groupId: w.group.id };
    const sep = await addExpense(repos, {
        ...base,
        categoryId: w.categoryId,
        paidBy: w.ana.user.id,
        amountInCents: 300_000,
        date: new Date("2026-09-10T12:00:00Z"),
    });
    await addShare(repos, sep.id, w.ana.user.id, 100_000);
    await addShare(repos, sep.id, w.beto.user.id, 200_000);
    await addExpense(repos, {
        ...base,
        categoryId: transportId,
        paidBy: w.beto.user.id,
        amountInCents: 120_050,
        date: new Date("2026-10-05T12:00:00Z"),
    });
    const nov = await addExpense(repos, {
        ...base,
        categoryId: w.categoryId,
        paidBy: w.ana.user.id,
        amountInCents: 50_099,
        date: new Date("2026-11-10T12:00:00Z"),
    });
    await addShare(repos, nov.id, w.beto.user.id, 50_099);
    await addExpense(repos, {
        ...base,
        categoryId: w.categoryId,
        amountInCents: 9_999,
        date: new Date("2026-05-31T12:00:00Z"),
    });
    await addExpense(repos, { ...base, categoryId: w.categoryId, amountInCents: 7_777, deleted: true });
    await w.budget({ limitAmountInCents: 40_000 });
    await w.owes(w.beto, w.ana, 250_000);
    await w.owes(w.ana, w.lector, 30_000);
    return { transportId };
}

export async function json(w: ReportsHttpWorld, report: string, query: string): Promise<Body> {
    const reply = await w.get(report, w.ana, query);
    if (reply.status !== 200) throw new Error(`${report}: ${String(reply.status)}`);
    return reply.body.data as Body;
}
