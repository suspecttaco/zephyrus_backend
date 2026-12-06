import type { PoolStats } from "../../application/persistence-metrics.js";

export interface PoolLike {
    totalCount?: number;
    idleCount?: number;
    waitingCount?: number;
    on(event: "error", listener: (error: Error) => void): unknown;
}

function isPoolLike(candidate: unknown): candidate is PoolLike & Required<Pick<PoolLike, "totalCount" | "idleCount">> {
    if (typeof candidate !== "object" || candidate === null) return false;
    const pool = candidate as PoolLike;
    return typeof pool.totalCount === "number" && typeof pool.idleCount === "number" && typeof pool.on === "function";
}

// El listener solo cuenta: un error de un cliente ocioso no debe tumbar el proceso ni cambiar el manejo actual.
export function createPoolStatsReader(pool: unknown, max: number): () => PoolStats | null {
    if (!isPoolLike(pool)) return () => null;
    let errors = 0;
    pool.on("error", () => {
        errors += 1;
    });
    return () => ({
        max,
        total: pool.totalCount,
        idle: pool.idleCount,
        waiting: Math.max(pool.waitingCount ?? 0, 0),
        errors,
    });
}
