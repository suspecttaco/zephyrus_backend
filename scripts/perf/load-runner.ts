import type { PerfFixtures } from "./synthetic-data.js";

export type CacheOutcome = "HIT" | "MISS" | "BYPASS" | "NONE";

export interface LoadResult {
    requests: number;
    errors: number;
    statuses: Record<string, number>;
    latenciesMs: number[];
    durationMs: number;
    cache: Record<CacheOutcome, number>;
}

export interface LoadOptions {
    baseUrl: string;
    urls: readonly string[];
    token: string;
    concurrency: number;
    requests?: number;
    durationMs?: number;
    warmup: number;
    warmupUrls?: readonly string[];
    fetchImpl?: typeof fetch;
    now?: () => number;
}

// Rango más cercano: el menor valor con al menos p % de las muestras por debajo o iguales.
export function percentile(sorted: readonly number[], p: number): number {
    if (sorted.length === 0) return 0;
    const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
    return sorted[Math.min(rank, sorted.length) - 1];
}

export function summarizeLatencies(latenciesMs: readonly number[]): {
    p50: number;
    p95: number;
    p99: number;
    max: number;
} {
    const sorted = [...latenciesMs].sort((a, b) => a - b);
    return {
        p50: percentile(sorted, 50),
        p95: percentile(sorted, 95),
        p99: percentile(sorted, 99),
        max: sorted.at(-1) ?? 0,
    };
}

function cacheOutcome(header: string | null): CacheOutcome {
    return header === "HIT" || header === "MISS" || header === "BYPASS" ? header : "NONE";
}

export async function runLoad(options: LoadOptions): Promise<LoadResult> {
    const { urls, concurrency, warmup } = options;
    if (urls.length === 0) throw new Error("urls must not be empty");
    if (options.requests === undefined && options.durationMs === undefined) {
        throw new Error("requests or durationMs is required");
    }
    const send = options.fetchImpl ?? fetch;
    const now = options.now ?? (() => performance.now());
    const headers = { authorization: `Bearer ${options.token}` };

    const hit = async (url: string): Promise<{ status: string; outcome: CacheOutcome; ms: number }> => {
        const started = now();
        try {
            const response = await send(`${options.baseUrl}${url}`, { headers });
            await response.arrayBuffer();
            return {
                status: String(response.status),
                outcome: cacheOutcome(response.headers.get("x-cache")),
                ms: now() - started,
            };
        } catch {
            return { status: "error", outcome: "NONE", ms: now() - started };
        }
    };

    const warmupSource = options.warmupUrls ?? urls;
    for (let index = 0; index < warmup && warmupSource.length > 0; index += 1) {
        await hit(warmupSource[index % warmupSource.length]);
    }

    const result: LoadResult = {
        requests: 0,
        errors: 0,
        statuses: {},
        latenciesMs: [],
        durationMs: 0,
        cache: { HIT: 0, MISS: 0, BYPASS: 0, NONE: 0 },
    };
    const started = now();
    let issued = 0;
    const worker = async (): Promise<void> => {
        for (;;) {
            if (options.requests !== undefined && issued >= options.requests) return;
            if (options.durationMs !== undefined && now() - started >= options.durationMs) return;
            const url = urls[issued % urls.length];
            issued += 1;
            const outcome = await hit(url);
            result.requests += 1;
            result.latenciesMs.push(outcome.ms);
            result.statuses[outcome.status] = (result.statuses[outcome.status] ?? 0) + 1;
            result.cache[outcome.outcome] += 1;
            if (!outcome.status.startsWith("2")) result.errors += 1;
        }
    };
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, () => worker()));
    result.durationMs = now() - started;
    return result;
}

function mulberry32(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export type Listing = "gastos" | "liquidaciones";

export interface PlannedUrl {
    listing: Listing;
    path: string;
}

type UrlFixtures = Pick<PerfFixtures, "hotGroupId" | "averageGroupId" | "categoryId">;

const LIMITS = [20, 50, 100] as const;
const EXPENSE_SORTS = [
    ["date", "desc"],
    ["date", "asc"],
    ["amountInCents", "desc"],
    ["createdAt", "asc"],
] as const;
const SETTLEMENT_SORTS = [
    ["createdAt", "asc"],
    ["createdAt", "desc"],
    ["amountInCents", "desc"],
    ["status", "asc"],
] as const;

export function buildUrls(fixtures: UrlFixtures, seed: number, count: number): PlannedUrl[] {
    const random = mulberry32(seed);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
    const seen = new Set<string>();
    const planned: PlannedUrl[] = [];
    let attempts = 0;
    while (planned.length < count && attempts < count * 50) {
        attempts += 1;
        const listing: Listing = random() < 0.5 ? "gastos" : "liquidaciones";
        const group = random() < 0.5 ? fixtures.hotGroupId : fixtures.averageGroupId;
        const roll = random();
        const page = roll < 0.3 ? 1 : roll < 0.9 ? 2 + Math.floor(random() * 49) : 10_000;
        const params = new URLSearchParams({ grupo: group, page: String(page), limit: String(pick(LIMITS)) });
        if (listing === "gastos") {
            const [sortBy, order] = pick(EXPENSE_SORTS);
            params.set("sortBy", sortBy);
            params.set("order", order);
            if (random() < 0.3) params.set("categoria", fixtures.categoryId);
            if (random() < 0.3) {
                const month = String(1 + Math.floor(random() * 12)).padStart(2, "0");
                params.set("mes", `${String(2024 + Math.floor(random() * 3))}-${month}`);
            }
        } else {
            const [sortBy, order] = pick(SETTLEMENT_SORTS);
            params.set("sortBy", sortBy);
            params.set("order", order);
            const pending = random();
            if (pending < 0.3) params.set("pendiente", "true");
            else if (pending < 0.5) params.set("pendiente", "false");
        }
        const path = `/api/v1/${listing}?${params.toString()}`;
        if (seen.has(path)) continue;
        seen.add(path);
        planned.push({ listing, path });
    }
    return planned;
}

export type ScenarioId = "A" | "B" | "C" | "D" | "E";

export interface ScenarioResult {
    scenario: ScenarioId;
    listing: Listing;
    load: LoadResult;
}

export const LATENCY_BUDGET_MS = 200;

export function hitRatio(load: LoadResult): number {
    const cached = load.cache.HIT + load.cache.MISS + load.cache.BYPASS;
    return cached === 0 ? 0 : load.cache.HIT / cached;
}

export function evaluateAssertions(results: readonly ScenarioResult[], budgetMs = LATENCY_BUDGET_MS): string[] {
    const failures: string[] = [];
    for (const { scenario, listing, load } of results) {
        const label = `scenario ${scenario} ${listing}`;
        const { p95 } = summarizeLatencies(load.latenciesMs);
        if (p95 >= budgetMs) failures.push(`${label}: p95 ${p95.toFixed(1)} ms is not under ${String(budgetMs)} ms`);
        const serverErrors = Object.entries(load.statuses).filter(([status]) => /^5|^error$/.test(status));
        const badCount = scenario === "E" ? serverErrors.reduce((sum, [, count]) => sum + count, 0) : load.errors;
        if (badCount > 0) failures.push(`${label}: ${String(badCount)} unexpected responses`);
        const ratio = hitRatio(load);
        if (scenario === "B" && ratio > 0.05) failures.push(`${label}: hit ratio ${ratio.toFixed(2)} above 0.05`);
        if ((scenario === "C" || scenario === "D") && ratio < 0.95) {
            failures.push(`${label}: hit ratio ${ratio.toFixed(2)} below 0.95`);
        }
    }
    return failures;
}
