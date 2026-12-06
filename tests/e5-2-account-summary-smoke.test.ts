import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AccountType } from "../src/domain/enums.js";
import { startEntitiesApp } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { withInstallmentWorld } from "./support/installment-http.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.resolve(root, "scripts", "official", "smoke_test.js");
const skip = existsSync(script) ? false : `no existe ${script}`;
const SMOKE_TIMEOUT_MS = 120_000;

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

const totals = (summary: Body) => [summary.balanceInCents, summary.installmentDebtInCents, summary.totalDebtInCents];

void test("R12: el flujo completo del resumen por cuenta sobre el servidor real en memoria", async () => {
    await withInstallmentWorld(async (world, app) => {
        const summary = (id: string, who = world.ana) => app.call("GET", `/api/v1/cuentas/${id}/resumen`, who);
        const card = await world.card(world.ana, 50_000);
        const debit = await world.card(world.ana, 0, AccountType.DEBIT);
        const foreign = await world.card(world.beto);

        const emptyCard = await summary(card.id);
        assert.equal(emptyCard.status, 200);
        assert.deepEqual([emptyCard.body.availableCreditInCents, emptyCard.body.pendingInstallments], [50_000, []]);

        const laptop = String(
            (
                await world.purchase(card.id, {
                    totalAmountInCents: 9_000,
                    totalInstallments: 3,
                    monthlyPaymentInCents: 3_000,
                })
            ).id,
        );
        const phone = String(
            (
                await world.purchase(card.id, {
                    totalAmountInCents: 2_000,
                    totalInstallments: 2,
                    monthlyPaymentInCents: 1_000,
                })
            ).id,
        );
        await world.purchase(
            foreign.id,
            { totalAmountInCents: 4_000, totalInstallments: 2, monthlyPaymentInCents: 2_000 },
            world.beto,
        );

        const start = await summary(card.id);
        assert.deepEqual(totals(start.body), [0, 11_000, 11_000]);
        assert.equal(start.body.nextInstallmentsTotalInCents, 4_000);
        assert.deepEqual(
            (start.body.pendingInstallments as Body[]).map((row) => row.purchaseId),
            [laptop, phone],
        );

        const debitSummary = await summary(debit.id);
        assert.deepEqual(
            [
                debitSummary.body.creditLimitInCents,
                debitSummary.body.totalDebtInCents,
                debitSummary.body.pendingInstallments,
            ],
            [null, 0, []],
        );

        assert.equal((await world.pay(world.ana, laptop, {})).status, 200);
        assert.deepEqual(totals((await summary(card.id)).body), [3_000, 8_000, 11_000]);
        assert.equal((await world.advance(world.ana, laptop, { count: 1 })).status, 200);
        assert.deepEqual(totals((await summary(card.id)).body), [6_000, 5_000, 11_000]);

        const payback = await app.call("POST", `/api/v1/accounts/${card.id}/movements`, world.ana, {
            type: "INCOME",
            amountInCents: 2_000,
            description: "abono",
        });
        assert.equal(payback.status, 201);
        const lowered = await summary(card.id);
        assert.deepEqual(totals(lowered.body), [4_000, 5_000, 9_000]);
        assert.equal(lowered.body.availableCreditInCents, 41_000);

        assert.equal((await world.pay(world.ana, laptop, {})).status, 409, "una mensualidad por ciclo");
        assert.equal((await world.advance(world.ana, laptop, { count: 1 })).status, 200);
        assert.equal((await world.pay(world.ana, phone, {})).status, 200);
        assert.equal((await world.cancel(world.ana, phone, {})).status, 200);
        const end = await summary(card.id);
        assert.deepEqual(totals(end.body), [7_000, 0, 7_000]);
        assert.deepEqual(end.body.pendingInstallments, []);
        assert.deepEqual(totals((await summary(foreign.id, world.beto)).body), [0, 4_000, 4_000]);

        assert.equal((await summary(card.id, world.beto)).status, 404);
        assert.equal((await summary("00000000-0000-4000-8000-00000000dead")).status, 404);
        assert.equal((await app.call("GET", `/api/v1/cuentas/${card.id}/resumen?x=1`, world.ana)).status, 400);
        assert.equal((await app.call("DELETE", `/api/v1/cuentas/${card.id}/resumen`, world.ana)).status, 405);
    });
});

void test("R12: el smoke oficial e5.2 sigue sin fallos con el resumen por cuenta montado", { skip }, async () => {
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
