import { test } from "node:test";
import assert from "node:assert/strict";
import { retryDelayMs } from "../src/application/retry-policy.js";

const policy = { baseMs: 1000, maxMs: 60_000 };

void test("R5: la espera crece de forma exponencial desde la base", () => {
    assert.deepEqual(
        [1, 2, 3, 4, 5, 6].map((attempt) => retryDelayMs(attempt, policy)),
        [1000, 2000, 4000, 8000, 16_000, 32_000],
    );
});

void test("R5: la espera nunca supera el tope", () => {
    assert.equal(retryDelayMs(7, policy), 60_000);
    assert.equal(retryDelayMs(20, policy), 60_000);
});

void test("R5: intentos enormes no desbordan a Infinity ni NaN", () => {
    assert.equal(retryDelayMs(10_000, policy), 60_000);
    assert.equal(retryDelayMs(1_000_000, { baseMs: 10, maxMs: 3_600_000 }), 3_600_000);
});

void test("R5: el intento 1 o menor usa la base", () => {
    assert.equal(retryDelayMs(1, policy), 1000);
    assert.equal(retryDelayMs(0, policy), 1000);
});
