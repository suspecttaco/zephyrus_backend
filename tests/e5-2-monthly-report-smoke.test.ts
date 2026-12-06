import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { errorCode, startEntitiesApp, withEntities } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp } from "./support/entities-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.resolve(root, "scripts", "official", "smoke_test.js");
const skip = existsSync(script) ? false : `no existe ${script}`;
const SMOKE_TIMEOUT_MS = 120_000;
const CLOCK = { now: () => new Date("2026-11-24T18:00:00Z") };
const MONTHLY = "/api/v1/reportes/mensual";

// El hijo se mata siempre en finally y la espera tiene plazo: un smoke colgado no deja un proceso huérfano.
async function runOfficialSmoke(
    baseURL: string,
    deliverable: string,
): Promise<{ code: number | null; lines: string[] }> {
    const url = new URL(baseURL);
    const output: string[] = [];
    const child = spawn(process.execPath, [script, `--deliverable=${deliverable}`], {
        env: { ...process.env, HOST: url.hostname, PORT: url.port },
    });
    let timer: NodeJS.Timeout | undefined;
    try {
        child.stdout.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        const code = await Promise.race([
            new Promise<number | null>((resolve, reject) => {
                child.once("error", reject);
                child.once("close", resolve);
            }),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    reject(new Error(`el smoke oficial superó ${String(SMOKE_TIMEOUT_MS)} ms`));
                }, SMOKE_TIMEOUT_MS);
            }),
        ]);
        return { code, lines: output.join("").split("\n") };
    } finally {
        clearTimeout(timer);
        if (child.exitCode === null) {
            const closed = new Promise<void>((resolve) =>
                child.once("close", () => {
                    resolve();
                }),
            );
            child.kill("SIGKILL");
            await closed;
        }
    }
}

async function createAccount(app: EntitiesApp, who: Actor, body: Body): Promise<string> {
    const reply = await app.call("POST", "/api/v1/accounts", who, body);
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return String(reply.body.id);
}

async function movement(app: EntitiesApp, who: Actor, accountId: string, body: Body): Promise<void> {
    const reply = await app.call("POST", `/api/v1/accounts/${accountId}/movements`, who, {
        description: "mov",
        ...body,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
}

async function seedAna(app: EntitiesApp, ana: Actor) {
    const debit = await createAccount(app, ana, { name: "Nomina", type: "DEBIT" });
    const cash = await createAccount(app, ana, { name: "Efectivo", type: "CASH" });
    const card = await createAccount(app, ana, { name: "Visa", type: "CREDIT", creditLimitInCents: 100_000 });
    await movement(app, ana, debit, { type: "INCOME", amountInCents: 100_000, date: "2026-11-02T15:00:00Z" });
    await movement(app, ana, debit, {
        type: "EXPENSE",
        amountInCents: 12_000,
        category: "GROCERIES",
        date: "2026-11-05T15:00:00Z",
    });
    await movement(app, ana, debit, { type: "EXPENSE", amountInCents: 3_000, date: "2026-11-05T16:00:00Z" });
    await movement(app, ana, debit, {
        type: "TRANSFER",
        amountInCents: 10_000,
        destinationAccountId: cash,
        date: "2026-11-06T15:00:00Z",
    });
    await movement(app, ana, cash, {
        type: "EXPENSE",
        amountInCents: 2_500,
        category: "TRANSPORT",
        date: "2026-11-07T15:00:00Z",
    });
    await movement(app, ana, card, {
        type: "EXPENSE",
        amountInCents: 20_000,
        category: "ENTERTAINMENT",
        date: "2026-11-08T15:00:00Z",
    });
    await movement(app, ana, debit, {
        type: "TRANSFER",
        amountInCents: 8_000,
        destinationAccountId: card,
        date: "2026-11-15T15:00:00Z",
    });
    const plan = await app.call("POST", "/api/v1/compras-plazos", ana, {
        accountId: card,
        description: "Laptop",
        totalAmountInCents: 6_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 1_000,
    });
    assert.equal(plan.status, 201);
    return { debit, cash, card };
}

const data = (body: Body): Body => body.data as Body;

void test("R17: el reporte mensual completo sobre el servidor real en memoria con reloj inyectado", async () => {
    await withEntities(async (app) => {
        const w = await reportsHttpWorld(app);
        const { ana, beto, ajeno } = w;
        const ids = await seedAna(app, ana);
        await w.spend({
            amountInCents: 3_000,
            shares: [
                [ana, 1_000],
                [beto, 1_500],
            ],
        });
        const betoAccount = await createAccount(app, beto, { name: "Beto", type: "DEBIT" });
        await movement(app, beto, betoAccount, { type: "INCOME", amountInCents: 500, date: "2026-11-03T15:00:00Z" });

        const reply = await app.call("GET", `${MONTHLY}?mes=2026-11&grupo=${w.group.id}`, ana);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        const report = data(reply.body);
        assert.deepEqual(
            [report.month, report.timeZone, report.from, report.to],
            ["2026-11", "America/Mexico_City", "2026-11-01T06:00:00.000Z", "2026-12-01T06:00:00.000Z"],
        );
        assert.deepEqual(
            [report.totalIncomeInCents, report.totalExpensesInCents, report.netInCents],
            [100_000, 37_500, 62_500],
        );
        assert.deepEqual(report.byCategory, [
            { category: "ENTERTAINMENT", totalInCents: 20_000 },
            { category: "GROCERIES", totalInCents: 12_000 },
            { category: "OTHER", totalInCents: 3_000 },
            { category: "TRANSPORT", totalInCents: 2_500 },
        ]);
        assert.deepEqual(report.byAccount, [
            {
                accountId: ids.cash,
                name: "Efectivo",
                type: "CASH",
                incomeInCents: 0,
                expensesInCents: 2_500,
                reimbursementsInCents: 0,
                cashLoansInCents: 0,
                loanRepaymentsInCents: 0,
            },
            {
                accountId: ids.debit,
                name: "Nomina",
                type: "DEBIT",
                incomeInCents: 100_000,
                expensesInCents: 15_000,
                reimbursementsInCents: 0,
                cashLoansInCents: 0,
                loanRepaymentsInCents: 0,
            },
            {
                accountId: ids.card,
                name: "Visa",
                type: "CREDIT",
                incomeInCents: 0,
                expensesInCents: 20_000,
                reimbursementsInCents: 0,
                cashLoansInCents: 0,
                loanRepaymentsInCents: 0,
            },
        ]);
        assert.deepEqual(report.cardPayments, {
            totalInCents: 8_000,
            payments: [{ accountId: ids.card, name: "Visa", totalInCents: 8_000, count: 1 }],
        });
        assert.deepEqual(report.cards, [
            {
                accountId: ids.card,
                name: "Visa",
                chargesInCents: 20_000,
                paymentsInCents: 8_000,
                balanceInCents: 12_000,
                creditLimitInCents: 100_000,
                installmentDebtInCents: 6_000,
                totalDebtInCents: 18_000,
            },
        ]);
        assert.deepEqual(
            (report.byPerson as Body[]).map((row) => [row.userId, row.paidInCents, row.owedInCents]),
            [
                [ana.user.id, 3_000, 1_500],
                [beto.user.id, 0, 1_500],
            ].sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
        );

        const summary = await app.call("GET", `/api/v1/cuentas/${ids.card}/resumen`, ana);
        const [card] = report.cards as Body[];
        for (const key of ["balanceInCents", "installmentDebtInCents", "totalDebtInCents"]) {
            assert.equal(card[key], summary.body[key], key);
        }

        const empty = data((await app.call("GET", `${MONTHLY}?mes=2026-09`, ana)).body);
        assert.deepEqual(
            [empty.totalIncomeInCents, empty.totalExpensesInCents, empty.byCategory, empty.byAccount, empty.byPerson],
            [0, 0, [], [], []],
        );
        assert.deepEqual(empty.cardPayments, { totalInCents: 0, payments: [] });
        assert.equal((empty.cards as Body[]).length, 1);
        assert.equal((empty.cards as Body[])[0].totalDebtInCents, 18_000);

        const betoReport = data((await app.call("GET", `${MONTHLY}?mes=2026-11`, beto)).body);
        assert.deepEqual([betoReport.totalIncomeInCents, betoReport.totalExpensesInCents], [500, 0]);
        assert.deepEqual(betoReport.cards, []);
        const stranger = data((await app.call("GET", `${MONTHLY}?mes=2026-11`, ajeno)).body);
        assert.deepEqual([stranger.totalIncomeInCents, stranger.byAccount, stranger.cards], [0, [], []]);
        assert.equal((await app.call("GET", `${MONTHLY}?grupo=${w.group.id}`, ajeno)).status, 403);

        assert.equal((await app.call("GET", `${MONTHLY}?mes=2026-13`, ana)).status, 400);
        assert.equal((await app.call("POST", MONTHLY, ana, {})).status, 405);
        assert.equal((await app.call("GET", MONTHLY)).status, 401);
    }, CLOCK);
});

void test("R17: un tope pequeno de hechos responde 422 y un mes sin datos sigue respondiendo 200", async () => {
    await withEntities(
        async (app) => {
            const w = await reportsHttpWorld(app);
            await seedAna(app, w.ana);
            const heavy = await app.call("GET", `${MONTHLY}?mes=2026-11`, w.ana);
            assert.equal(heavy.status, 422);
            assert.equal(errorCode(heavy), "unprocessable_entity");
            assert.equal((await app.call("GET", `${MONTHLY}?mes=2026-09`, w.ana)).status, 200);
        },
        { ...CLOCK, reportMaxFacts: 3 },
    );
});

void test("R17: el smoke oficial e5.2 sigue sin fallos con el reporte mensual montado", { skip }, async () => {
    const app = await startEntitiesApp();
    try {
        const { code, lines } = await runOfficialSmoke(app.baseURL, "e5.2");
        assert.deepEqual(
            lines.filter((line) => line.includes("[✗ FALLO]")),
            [],
            lines.join("\n"),
        );
        assert.equal(code, 0);
    } finally {
        await app.close();
    }
});
