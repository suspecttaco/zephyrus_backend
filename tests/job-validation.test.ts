import { test } from "node:test";
import assert from "node:assert/strict";
import { assertEnqueueable } from "../src/application/job-validation.js";
import { InvalidJobError, type JobData } from "../src/application/job-queue.js";

const MAX = 1024;

function rejects(name: string, data: JobData, options = {}, max = MAX): void {
    assert.throws(() => {
        assertEnqueueable(name, data, options, max);
    }, InvalidJobError);
}

void test("R1: un nombre vacío o de más de 100 caracteres es inválido", () => {
    rejects("", {});
    rejects("x".repeat(101), {});
    assert.doesNotThrow(() => {
        assertEnqueueable("x".repeat(100), {}, {}, MAX);
    });
});

void test("R1: delayMs negativo, fraccionario o no finito es inválido", () => {
    for (const delayMs of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) rejects("a", {}, { delayMs });
    assert.doesNotThrow(() => {
        assertEnqueueable("a", {}, { delayMs: 0 }, MAX);
    });
});

void test("R1: un jobId vacío, entero o con ':' es inválido", () => {
    rejects("a", {}, { jobId: "" });
    rejects("a", {}, { jobId: "x:y" });
    rejects("a", {}, { jobId: "123" });
    assert.doesNotThrow(() => {
        assertEnqueueable("a", {}, { jobId: "x-y_1" }, MAX);
    });
});

void test("R1: datos cíclicos o con BigInt no son serializables", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    rejects("a", cyclic as JobData);
    rejects("a", { n: 1n } as unknown as JobData);
});

void test("R1: el tamaño del JSON se mide en bytes UTF-8 con el límite exacto aceptado", () => {
    const overhead = Buffer.byteLength(JSON.stringify({ v: "" }), "utf8");
    const exact = { v: "a".repeat(MAX - overhead) };
    assert.equal(Buffer.byteLength(JSON.stringify(exact), "utf8"), MAX);
    assert.doesNotThrow(() => {
        assertEnqueueable("a", exact, {}, MAX);
    });
    rejects("a", { v: "a".repeat(MAX - overhead + 1) });
    rejects("a", { v: "ñ".repeat((MAX - overhead) / 2 + 1) });
});
