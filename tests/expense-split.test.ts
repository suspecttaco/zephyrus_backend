import { test } from "node:test";
import assert from "node:assert/strict";
import { ExpenseSplitMismatchError, InvalidExpenseError } from "../src/domain/errors.js";
import { computeSplit } from "../src/domain/expense-split.js";
import type { SplitRequest } from "../src/domain/expense-split.js";

const ids = (count: number) => Array.from({ length: count }, (_, index) => `user-${String(index).padStart(3, "0")}`);
const amounts = (parts: { amountInCents: number }[]) => parts.map((part) => part.amountInCents);
const equal = (count: number): SplitRequest => ({
    type: "equal",
    participants: ids(count).map((userId) => ({ userId })),
});
const sum = (values: number[]) => values.reduce((acc, value) => acc + value, 0);

void test("R2: 100 entre 3 en partes iguales da 34, 33, 33 y conserva el orden de entrada", () => {
    const parts = computeSplit(100, equal(3));
    assert.deepEqual(amounts(parts), [34, 33, 33]);
    assert.deepEqual(
        parts.map((part) => part.userId),
        ids(3),
    );
});

void test("R2: porcentajes 50/30/20 sobre 101 dan 51, 30, 20", () => {
    const [a, b, c] = ids(3);
    const parts = computeSplit(101, {
        type: "percentage",
        participants: [
            { userId: a, basisPoints: 5000 },
            { userId: b, basisPoints: 3000 },
            { userId: c, basisPoints: 2000 },
        ],
    });
    assert.deepEqual(amounts(parts), [51, 30, 20]);
});

void test("R2: porcentajes 33.33/33.33/33.34 sobre 100 dan 33, 33, 34 por mayor resto", () => {
    const [a, b, c] = ids(3);
    const parts = computeSplit(100, {
        type: "percentage",
        participants: [
            { userId: a, basisPoints: 3333 },
            { userId: b, basisPoints: 3333 },
            { userId: c, basisPoints: 3334 },
        ],
    });
    assert.deepEqual(amounts(parts), [33, 33, 34]);
});

void test("R2: shares 2:1:1 sobre 10 dan 5, 3, 2 (empate al primero en orden del cuerpo)", () => {
    const [a, b, c] = ids(3);
    const parts = computeSplit(10, {
        type: "shares",
        participants: [
            { userId: a, shares: 2 },
            { userId: b, shares: 1 },
            { userId: c, shares: 1 },
        ],
    });
    assert.deepEqual(amounts(parts), [5, 3, 2]);
});

void test("R2: un total menor que el numero de participantes deja partes en cero", () => {
    assert.deepEqual(amounts(computeSplit(2, equal(5))), [1, 1, 0, 0, 0]);
});

void test("R2: un solo participante recibe todo", () => {
    assert.deepEqual(amounts(computeSplit(12_345, equal(1))), [12_345]);
});

void test("R2: con T cercano a MAX_SAFE_INTEGER la suma sigue siendo exacta (3 y 7 participantes)", () => {
    const total = Number.MAX_SAFE_INTEGER;
    assert.deepEqual(amounts(computeSplit(total, equal(3))), [3002399751580331, 3002399751580330, 3002399751580330]);
    const seven = amounts(computeSplit(total, equal(7)));
    assert.equal(sum(seven), total);
    assert.ok(seven.every((value) => value === Math.floor(total / 7) || value === Math.floor(total / 7) + 1));

    const [a, b] = ids(2);
    const weighted = computeSplit(total, {
        type: "percentage",
        participants: [
            { userId: a, basisPoints: 9999 },
            { userId: b, basisPoints: 1 },
        ],
    });
    assert.equal(sum(amounts(weighted)), total);
    assert.ok(weighted[0].amountInCents > weighted[1].amountInCents);
});

void test("R2: exact devuelve las partes enviadas sin redondeo", () => {
    const [a, b] = ids(2);
    const parts = computeSplit(100, {
        type: "exact",
        participants: [
            { userId: a, amountInCents: 99 },
            { userId: b, amountInCents: 1 },
        ],
    });
    assert.deepEqual(parts, [
        { userId: a, amountInCents: 99 },
        { userId: b, amountInCents: 1 },
    ]);
});

void test("R3: porcentajes que no suman 10000 y exact que no suma el monto lanzan ExpenseSplitMismatchError", () => {
    const [a, b] = ids(2);
    assert.throws(
        () =>
            computeSplit(100, {
                type: "percentage",
                participants: [
                    { userId: a, basisPoints: 5000 },
                    { userId: b, basisPoints: 4999 },
                ],
            }),
        ExpenseSplitMismatchError,
    );
    assert.throws(
        () =>
            computeSplit(100, {
                type: "exact",
                participants: [
                    { userId: a, amountInCents: 60 },
                    { userId: b, amountInCents: 41 },
                ],
            }),
        ExpenseSplitMismatchError,
    );
});

void test("R2: pesos en cero, negativos o no enteros, lista vacia y monto invalido lanzan InvalidExpenseError", () => {
    const [a, b] = ids(2);
    const shares = (first: number, second: number): SplitRequest => ({
        type: "shares",
        participants: [
            { userId: a, shares: first },
            { userId: b, shares: second },
        ],
    });
    assert.throws(() => computeSplit(100, shares(0, 1)), InvalidExpenseError);
    assert.throws(() => computeSplit(100, shares(-1, 2)), InvalidExpenseError);
    assert.throws(() => computeSplit(100, shares(1.5, 1)), InvalidExpenseError);
    assert.throws(
        () =>
            computeSplit(100, {
                type: "percentage",
                participants: [
                    { userId: a, basisPoints: 0 },
                    { userId: b, basisPoints: 10_000 },
                ],
            }),
        InvalidExpenseError,
    );
    assert.throws(() => computeSplit(100, { type: "equal", participants: [] }), InvalidExpenseError);
    assert.throws(() => computeSplit(0, equal(2)), InvalidExpenseError);
    assert.throws(() => computeSplit(10.5, equal(2)), InvalidExpenseError);
});

function mulberry32(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function randomInt(random: () => number, min: number, max: number): number {
    return min + Math.floor(random() * (max - min + 1));
}

function randomBasisPoints(random: () => number, count: number): number[] {
    const cuts = new Set<number>();
    while (cuts.size < count - 1) cuts.add(randomInt(random, 1, 9999));
    const points = [0, ...[...cuts].sort((x, y) => x - y), 10_000];
    return points.slice(1).map((point, index) => point - points[index]);
}

void test("R2: propiedades con semilla fija (2000 casos) para equal, percentage y shares", () => {
    const random = mulberry32(20261115);
    for (let run = 0; run < 2000; run++) {
        const count = randomInt(random, 1, 12);
        const total = random() < 0.2 ? randomInt(random, 1, count + 2) : randomInt(random, 1, 5_000_000_000);
        const participants = ids(count);
        const kind = run % 3;
        let request: SplitRequest;
        let weights: bigint[];
        if (kind === 0) {
            request = { type: "equal", participants: participants.map((userId) => ({ userId })) };
            weights = participants.map(() => 1n);
        } else if (kind === 1) {
            const points = randomBasisPoints(random, count);
            request = {
                type: "percentage",
                participants: participants.map((userId, index) => ({ userId, basisPoints: points[index] })),
            };
            weights = points.map(BigInt);
        } else {
            const parts = participants.map(() => randomInt(random, 1, 1000));
            request = {
                type: "shares",
                participants: participants.map((userId, index) => ({ userId, shares: parts[index] })),
            };
            weights = parts.map(BigInt);
        }

        const result = computeSplit(total, request);
        const weightSum = weights.reduce((acc, weight) => acc + weight, 0n);
        assert.equal(sum(amounts(result)), total, `suma exacta (caso ${String(run)})`);
        assert.deepEqual(
            result.map((part) => part.userId),
            participants,
            `orden de entrada (caso ${String(run)})`,
        );
        result.forEach((part, index) => {
            const base = Number((BigInt(total) * weights[index]) / weightSum);
            assert.ok(part.amountInCents >= 0, `nunca negativa (caso ${String(run)})`);
            assert.ok(
                part.amountInCents === base || part.amountInCents === base + 1,
                `base o base + 1 (caso ${String(run)})`,
            );
        });
        assert.deepEqual(computeSplit(total, request), result, `determinismo (caso ${String(run)})`);
    }
});

void test("R2: propiedad exact con semilla fija: las partes salen identicas a las enviadas", () => {
    const random = mulberry32(77);
    for (let run = 0; run < 500; run++) {
        const count = randomInt(random, 1, 10);
        const parts = ids(count).map((userId) => ({ userId, amountInCents: randomInt(random, 0, 1_000_000) }));
        const total = sum(amounts(parts));
        if (total === 0) continue;
        assert.deepEqual(computeSplit(total, { type: "exact", participants: parts }), parts);
    }
});
