import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountType } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";
import type { Actor } from "./support/entities-support.js";
import { seedRichHousehold } from "./support/export-oracle.js";
import { readPdfText, readXlsx } from "./support/export-readers.js";
import { addInstallment, addMovement } from "./support/report-facts.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import type { ReportsHttpWorld } from "./support/reports-http.js";

const NOW = new Date("2026-11-24T18:00:00Z");
const SECRET_TEXT = ["Zafiro", "Cuenta Secreta", "Tarjeta Oculta"];
const SECRET_NUMBERS = [123_456_789, 424_242, 777_777, 876_543, 313_373];

const withWorld = (run: (w: ReportsHttpWorld) => Promise<void>) =>
    withEntities(async (app) => run(await reportsHttpWorld(app)), { now: () => NOW });

async function seedPersonalData(w: ReportsHttpWorld): Promise<void> {
    for (const [who, label] of [
        [w.ana, "Zafiro A"],
        [w.beto, "Zafiro B"],
        [w.adminGlobal, "Zafiro G"],
    ] as [Actor, string][]) {
        const debit = await w.account(who, { name: `Cuenta Secreta ${label}`, balanceInCents: 123_456_789 });
        await addMovement(w.app.repos, debit.id, { amountInCents: 424_242, date: new Date("2026-11-10T12:00:00Z") });
        await addMovement(w.app.repos, debit.id, { amountInCents: 777_777, date: new Date("2026-10-10T12:00:00Z") });
        const card = await w.account(who, {
            name: `Tarjeta Oculta ${label}`,
            type: AccountType.CREDIT,
            balanceInCents: 876_543,
            creditLimitInCents: 5_000_000,
        });
        await addInstallment(w.app.repos, card.id, { monthlyPaymentInCents: 313_373, totalInstallments: 6 });
    }
}

function everything(bytes: Uint8Array, kind: "xlsx" | "pdf"): string {
    if (kind === "pdf") {
        return readPdfText(bytes).text;
    }
    const file = readXlsx(bytes);
    return file.sheets
        .flatMap((sheet) => sheet.rows.flatMap((row) => row.map((cell) => String(cell?.value ?? ""))))
        .concat(file.entries)
        .join("\n");
}

function assertPrivate(text: string, label: string): void {
    for (const secret of SECRET_TEXT) assert.ok(!text.includes(secret), `${label}: ${secret}`);
    for (const cents of SECRET_NUMBERS) {
        const formatted = (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 });
        assert.ok(!text.includes(`$${formatted}`), `${label}: $${formatted}`);
        assert.ok(!text.includes(formatted), `${label}: ${formatted}`);
        assert.ok(!text.includes(String(cents / 100)), `${label}: ${String(cents / 100)}`);
    }
    assert.doesNotMatch(text, /@/, `${label}: correo`);
}

void test("R4: cuentas, saldos y movimientos personales no aparecen en el xlsx ni en el PDF de ningún solicitante", () =>
    withWorld(async (w) => {
        await seedRichHousehold(w);
        await seedPersonalData(w);
        for (const [who, label] of [
            [w.ana, "administrador del hogar"],
            [w.beto, "miembro"],
            [w.lector, "lector"],
        ] as [Actor, string][]) {
            const xlsx = await w.download("excel", who);
            const pdf = await w.download("pdf", who);
            assert.equal(xlsx.status, 200, label);
            assert.equal(pdf.status, 200, label);
            assertPrivate(everything(xlsx.bytes, "xlsx"), `xlsx ${label}`);
            assertPrivate(everything(pdf.bytes, "pdf"), `pdf ${label}`);
        }
        for (const format of ["excel", "pdf"] as const) {
            assert.equal((await w.download(format, w.adminGlobal)).status, 403, format);
        }
    }));

void test("R4: el archivo no cambia por los datos personales del solicitante", () =>
    withWorld(async (w) => {
        await seedRichHousehold(w);
        const before = await w.download("pdf", w.beto);
        await seedPersonalData(w);
        const after = await w.download("pdf", w.beto);
        assert.deepEqual(after.bytes, before.bytes);
        assert.equal((await w.download("pdf", w.adminGlobal)).status, 403);
    }));

void test("R6/R7: nombres de miembros sí, correos no; metadatos sin autor ni ids", () =>
    withWorld(async (w) => {
        await seedRichHousehold(w);
        const pdf = await w.download("pdf", w.ana);
        const text = readPdfText(pdf.bytes);
        assert.ok(text.lines.includes("Ana Pérez"));
        assert.ok(!text.raw.includes(w.ana.user.email.toString()));
        assert.doesNotMatch(text.raw, /\/Author/);
        for (const id of [w.ana.user.id, w.beto.user.id, w.group.id]) assert.ok(!text.raw.includes(id), id);
        const excel = await w.download("excel", w.ana);
        const file = readXlsx(excel.bytes);
        assert.deepEqual(
            file.entries.filter((name) => name.startsWith("docProps")),
            [],
        );
        const all = everything(excel.bytes, "xlsx");
        assert.ok(!all.includes(w.ana.user.email.toString()));
        assert.ok(!all.includes(w.group.id));
        assert.ok(all.includes(w.ana.user.id));
    }));
