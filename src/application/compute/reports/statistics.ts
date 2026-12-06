import { roundHalfUp, roundTo2 } from "./shared.js";

// Rango más cercano: devuelve siempre un valor presente en los datos (sorted ascendente, no vacío).
export function nearestRankPercentile(sorted: readonly number[], percentile: number): number {
    return sorted[Math.ceil((percentile / 100) * sorted.length) - 1];
}

export function medianOf(sorted: readonly number[]): number {
    const middle = sorted.length >> 1;
    if (sorted.length % 2 === 1) return sorted[middle];
    return roundHalfUp((sorted[middle - 1] + sorted[middle]) / 2);
}

export const TREND_FLAT_THRESHOLD_PERCENT = 5;
const MIN_TREND_POINTS = 3;

export interface Trend {
    method: "linear-regression";
    points: number;
    direction: "up" | "down" | "flat" | "insufficient_data";
    slopeInCentsPerMonth: number | null;
    slopePercentOfMean: number | null;
}

// BigInt en las sumas: n * Σxy rebasa Number.MAX_SAFE_INTEGER con totales mensuales cercanos al tope de 5e13 centavos.
export function linearTrend(values: readonly number[]): Trend {
    const n = values.length;
    if (n < MIN_TREND_POINTS) {
        return {
            method: "linear-regression",
            points: n,
            direction: "insufficient_data",
            slopeInCentsPerMonth: null,
            slopePercentOfMean: null,
        };
    }
    let sumX = 0n;
    let sumY = 0n;
    let sumXY = 0n;
    let sumXX = 0n;
    values.forEach((value, index) => {
        const x = BigInt(index);
        const y = BigInt(value);
        sumX += x;
        sumY += y;
        sumXY += x * y;
        sumXX += x * x;
    });
    const count = BigInt(n);
    const slope = Number(count * sumXY - sumX * sumY) / Number(count * sumXX - sumX * sumX);
    const mean = Number(sumY) / n;
    const slopePercentOfMean = mean === 0 ? null : roundTo2((slope / mean) * 100);
    let direction: Trend["direction"] = "flat";
    if (slopePercentOfMean !== null) {
        if (slopePercentOfMean >= TREND_FLAT_THRESHOLD_PERCENT) direction = "up";
        else if (slopePercentOfMean <= -TREND_FLAT_THRESHOLD_PERCENT) direction = "down";
    }
    return {
        method: "linear-regression",
        points: n,
        direction,
        slopeInCentsPerMonth: roundHalfUp(slope),
        slopePercentOfMean,
    };
}
