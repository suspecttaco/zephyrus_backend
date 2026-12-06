import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const CHILD = join(ROOT, "tests/support/monthly-report-timezone-child.ts");
const SOURCES = [
    "src/application/use-cases/reports/get-monthly-report.ts",
    "src/application/use-cases/reports/monthly-aggregation.ts",
    "src/application/use-cases/reports/person-shares.ts",
    "src/application/month-range.ts",
];

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

function runWithZone(timeZone: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--import", "tsx", CHILD], {
            cwd: ROOT,
            env: { ...process.env, TZ: timeZone },
        });
        let output = "";
        let errors = "";
        child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()));
        const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
        child.on("error", reject);
        child.on("close", (status) => {
            clearTimeout(timer);
            if (status === 0) resolve(output.replace(UUID, "<id>"));
            else reject(new Error(`TZ=${timeZone} terminó con ${String(status)}: ${errors}`));
        });
    });
}

void test("R9: el reporte da el mismo resultado con TZ=UTC y con TZ=Pacific/Kiritimati", async () => {
    const [utc, kiritimati] = [await runWithZone("UTC"), await runWithZone("Pacific/Kiritimati")];
    assert.equal(kiritimati, utc);

    const [current, december, january, february] = JSON.parse(utc) as {
        month: string;
        totalExpensesInCents: number;
        totalIncomeInCents: number;
    }[];
    assert.deepEqual(
        [current.month, current.totalExpensesInCents, current.totalIncomeInCents],
        ["2026-11", 2 + 4, 1_000],
    );
    assert.deepEqual([december.month, december.totalExpensesInCents], ["2026-12", 8]);
    assert.deepEqual([january.month, january.totalExpensesInCents], ["2027-01", 16]);
    assert.equal(february.totalExpensesInCents, 0);
});

void test("R9: el reporte no construye fechas locales con new Date(anio, mes, dia)", () => {
    for (const file of SOURCES) {
        const text = readFileSync(join(ROOT, file), "utf8");
        assert.doesNotMatch(text, /new Date\([^()]*,/, file);
        assert.doesNotMatch(text, /\.(getFullYear|getMonth|getDate|getHours|setHours|setDate|setMonth)\(/, file);
    }
});
