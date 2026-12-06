import { test } from "node:test";
import assert from "node:assert/strict";
import { createInstallmentChargeHandler } from "../src/application/use-cases/installment-purchases/process-installment-charge.js";
import { INSTALLMENT_CHARGE_JOB } from "../src/application/installment-charge-job.js";
import type { JobContext } from "../src/application/job-queue.js";

const ID = "6f1c1d52-3c33-4b0b-8a3d-1d9f4b1f2a10";
const NOW = new Date("2026-12-15T18:00:00Z");

function job(data: Record<string, unknown>): JobContext {
    return { id: "j", name: INSTALLMENT_CHARGE_JOB, data, attempt: 1 } as unknown as JobContext;
}

void test("R7: payload valido invoca el caso de uso con el reloj inyectado y confirma", async () => {
    const calls: unknown[] = [];
    const handler = createInstallmentChargeHandler({
        charge: {
            execute: (input) => {
                calls.push(input);
                return Promise.resolve({ charged: 1 });
            },
        },
        now: () => NOW,
    });
    assert.deepEqual(await handler(job({ purchaseId: ID, installmentNumber: 3 })), { outcome: "ack" });
    assert.deepEqual(calls, [{ purchaseId: ID, installmentNumber: 3, now: NOW }]);
});

void test("R7: payload invalido es nack sin reintento y no invoca el caso de uso", async () => {
    let calls = 0;
    const handler = createInstallmentChargeHandler({
        charge: {
            execute: () => {
                calls += 1;
                return Promise.resolve({ charged: 0 });
            },
        },
    });
    for (const data of [
        {},
        { purchaseId: "no-uuid", installmentNumber: 1 },
        { purchaseId: ID, installmentNumber: 0 },
        { purchaseId: ID, installmentNumber: 1.5 },
        { purchaseId: ID, installmentNumber: "1" },
    ]) {
        assert.deepEqual(await handler(job(data)), { outcome: "nack", reason: "invalid payload", retry: false });
    }
    assert.equal(calls, 0);
});

void test("R7: un fallo del caso de uso se propaga para que la cola reintente", async () => {
    const handler = createInstallmentChargeHandler({
        charge: { execute: () => Promise.reject(new Error("db down")) },
    });
    await assert.rejects(handler(job({ purchaseId: ID, installmentNumber: 1 })), /db down/);
});
