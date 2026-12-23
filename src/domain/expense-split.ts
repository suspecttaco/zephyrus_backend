import { ExpenseSplitMismatchError, InvalidExpenseError } from "./errors.js";

export const FULL_BASIS_POINTS = 10_000;

export type SplitRequest =
    | { type: "equal"; participants: { userId: string }[] }
    | { type: "percentage"; participants: { userId: string; basisPoints: number }[] }
    | { type: "shares"; participants: { userId: string; shares: number }[] }
    | { type: "exact"; participants: { userId: string; amountInCents: number }[] };

export interface SplitPart {
    userId: string;
    amountInCents: number;
}

export function computeSplit(totalInCents: number, request: SplitRequest): SplitPart[] {
    if (request.participants.length === 0) {
        throw new InvalidExpenseError("a split needs at least one participant");
    }
    if (!Number.isSafeInteger(totalInCents) || totalInCents <= 0) {
        throw new InvalidExpenseError("the amount must be a positive integer number of cents");
    }
    switch (request.type) {
        case "equal":
            return allocate(
                totalInCents,
                request.participants.map((p) => ({ userId: p.userId, weight: 1 })),
            );
        case "percentage": {
            const weights = request.participants.map((p) => ({ userId: p.userId, weight: p.basisPoints }));
            requirePositiveIntegers(weights);
            if (weights.reduce((sum, w) => sum + w.weight, 0) !== FULL_BASIS_POINTS) {
                throw new ExpenseSplitMismatchError("the percentages must add up to 100%", "participants");
            }
            return allocate(totalInCents, weights);
        }
        case "shares": {
            const weights = request.participants.map((p) => ({ userId: p.userId, weight: p.shares }));
            requirePositiveIntegers(weights);
            return allocate(totalInCents, weights);
        }
        case "exact": {
            const parts = request.participants.map((p) => ({ userId: p.userId, amountInCents: p.amountInCents }));
            if (parts.some((p) => !Number.isSafeInteger(p.amountInCents) || p.amountInCents < 0)) {
                throw new InvalidExpenseError("every share must be a non-negative integer number of cents");
            }
            if (parts.reduce((sum, p) => sum + p.amountInCents, 0) !== totalInCents) {
                throw new ExpenseSplitMismatchError("the shares must add up to the expense amount", "participants");
            }
            return parts;
        }
    }
}

function requirePositiveIntegers(weights: { weight: number }[]): void {
    if (weights.some((w) => !Number.isSafeInteger(w.weight) || w.weight <= 0)) {
        throw new InvalidExpenseError("every weight must be a positive integer");
    }
}

// Mayor resto en BigInt: T * w puede superar Number.MAX_SAFE_INTEGER y un redondeo por parte no garantiza la suma.
function allocate(total: number, weights: { userId: string; weight: number }[]): SplitPart[] {
    const t = BigInt(total);
    const sum = weights.reduce((acc, w) => acc + BigInt(w.weight), 0n);
    const bases = weights.map((w) => (t * BigInt(w.weight)) / sum);
    const remainders = weights.map((w) => (t * BigInt(w.weight)) % sum);
    const leftover = Number(t - bases.reduce((acc, b) => acc + b, 0n));

    const order = weights
        .map((_, index) => index)
        .sort((a, b) => (remainders[a] === remainders[b] ? a - b : remainders[a] > remainders[b] ? -1 : 1));
    const extra = new Set(order.slice(0, leftover));

    return weights.map((w, index) => ({
        userId: w.userId,
        amountInCents: Number(bases[index]) + (extra.has(index) ? 1 : 0),
    }));
}
