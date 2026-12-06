import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AccountType } from "../src/domain/enums.js";
import { startEntitiesApp } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { INSTALLMENT_PURCHASES, withInstallmentWorld } from "./support/installment-http.js";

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

void test("R18: el flujo completo de compras a plazos sobre el servidor real en memoria", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card(world.ana, 20_000);
        const debit = await world.card(world.ana, 0, AccountType.DEBIT);

        assert.equal((await app.call("POST", INSTALLMENT_PURCHASES, world.ana, {})).status, 400);
        assert.equal((await world.create(world.ana, debit.id)).status, 422);
        assert.equal((await world.create(world.beto, card.id)).status, 422);

        const created = await world.create(world.ana, card.id, {
            totalAmountInCents: 9_000,
            totalInstallments: 3,
            monthlyPaymentInCents: 3_000,
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const id = String(created.body.id);
        assert.deepEqual([created.body.paidInstallments, created.body.remainingDebtInCents], [0, 9_000]);
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 0);
        assert.equal((await world.account(world.ana, card.id)).body.installmentReservedInCents, 9_000);
        assert.equal(created.body.status, "ACTIVE");

        const paid = await world.pay(world.ana, id, {});
        assert.equal(paid.status, 200, JSON.stringify(paid.body));
        const afterPay = paid.body.purchase as Body;
        assert.deepEqual([afterPay.paidInstallments, afterPay.remainingInstallments], [1, 2]);
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 3_000);
        assert.equal((await world.pay(world.ana, id, {})).status, 409, "una mensualidad por ciclo");

        assert.equal((await world.advance(world.ana, id, { count: 5 })).status, 409);
        const advanced = await world.advance(world.ana, id, { count: 1 });
        assert.equal(advanced.status, 200);
        assert.equal((advanced.body.purchase as Body).advancedInstallments, 1);
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 6_000);

        // Una tarjeta sin crédito para la deuda total rechaza el alta y no deja compra ni reserva.
        const before = (await world.get(world.ana, id)).body;
        const atLimit = await world.card(world.ana, 2_000);
        const blocked = await world.create(world.ana, atLimit.id, {
            totalAmountInCents: 3_000,
            totalInstallments: 1,
            monthlyPaymentInCents: 3_000,
        });
        assert.equal(blocked.status, 409);
        assert.equal((await world.list(world.ana, atLimit.id)).body.total, 0);
        assert.equal((await world.account(world.ana, atLimit.id)).body.installmentReservedInCents, 0);
        assert.deepEqual((await world.get(world.ana, id)).body, before);

        const settled = await world.advance(world.ana, id, { count: 1 });
        assert.equal(settled.status, 200);
        assert.equal((settled.body.purchase as Body).active, false);
        assert.equal((settled.body.purchase as Body).status, "SETTLED");
        assert.equal((await world.pay(world.ana, id, {})).status, 409);

        const other = String(
            (
                await world.purchase(card.id, {
                    totalAmountInCents: 2_000,
                    totalInstallments: 2,
                    monthlyPaymentInCents: 1_000,
                })
            ).id,
        );
        await world.pay(world.ana, other, {});
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 10_000);
        assert.equal((await world.cancel(world.beto, other, {})).status, 404);
        assert.equal((await world.pay(world.beto, other, {})).status, 404);
        const cancelled = await world.cancel(world.ana, other, {});
        assert.equal(cancelled.status, 200);
        assert.equal(cancelled.body.active, false);
        assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 9_000);
        assert.equal((await world.account(world.ana, card.id)).body.installmentReservedInCents, 0);
        const rows = (await world.movements(world.ana, card.id)).filter((row) => row.type === "INCOME");
        assert.deepEqual(
            rows.map((row) => [row.amountInCents, row.description]),
            [[1_000, "Reembolso: Laptop"]],
        );

        const listed = await world.list(world.ana, card.id, "activa=false");
        assert.equal(listed.body.total, 2);
        assert.equal((await world.list(world.beto, card.id)).status, 404);
    });
});

void test("R18: el smoke oficial e5.2 sigue sin fallos con las compras a plazos montadas", { skip }, async () => {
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
