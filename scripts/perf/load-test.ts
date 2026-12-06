import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createServer, connect } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { openPerfDataSource, resolvePerfDatabase } from "./database.js";
import {
    buildUrls,
    evaluateAssertions,
    hitRatio,
    runLoad,
    summarizeLatencies,
    type Listing,
    type LoadResult,
    type PlannedUrl,
    type ScenarioId,
    type ScenarioResult,
} from "./load-runner.js";
import { isPerfProfile, loadFixtures, PROFILES, type PerfProfile } from "./synthetic-data.js";

const run = promisify(execFile);
const HEALTH_TIMEOUT_MS = 60_000;
const WARMUP_REQUESTS = 50;

interface Options {
    label: string;
    profile: PerfProfile;
    concurrency: number;
    urls: number;
    seed: number;
    assert: boolean;
}

function parseOptions(argv: readonly string[], env: NodeJS.ProcessEnv): Options {
    const read = (name: string): string | undefined => {
        const index = argv.indexOf(name);
        return index === -1 ? undefined : argv[index + 1];
    };
    const profile = read("--profile") ?? "standard";
    if (!isPerfProfile(profile)) throw new Error(`unknown profile; use one of: ${Object.keys(PROFILES).join(", ")}`);
    const label = read("--label") ?? "report";
    if (!/^[a-z0-9-]+$/.test(label)) throw new Error("--label must match ^[a-z0-9-]+$");
    const integer = (name: string, fallback: number, min: number, max: number): number => {
        const raw = read(name);
        const value = raw === undefined ? fallback : Number(raw);
        if (!Number.isInteger(value) || value < min || value > max)
            throw new Error(`${name} must be ${String(min)}-${String(max)}`);
        return value;
    };
    return {
        label,
        profile,
        concurrency: integer("--concurrency", 10, 1, 200),
        urls: integer("--requests", 200, 20, 5000),
        seed: Number(env.PERF_SEED ?? 1),
        assert: argv.includes("--assert"),
    };
}

async function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            const port = typeof address === "object" && address !== null ? address.port : 0;
            server.close(() => {
                resolve(port);
            });
        });
    });
}

interface ServerHandle {
    baseUrl: string;
    stop(): Promise<void>;
}

const running = new Set<ChildProcess>();
process.on("exit", () => {
    for (const child of running) child.kill("SIGKILL");
});

async function startServer(extraEnv: Record<string, string>, databaseUrl: string): Promise<ServerHandle> {
    const port = await freePort();
    const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv };
    delete env.REDIS_URL;
    if (extraEnv.REDIS_URL) env.REDIS_URL = extraEnv.REDIS_URL;
    Object.assign(env, {
        PERSISTENCE_DRIVER: "postgres",
        DATABASE_URL: databaseUrl,
        PORT: String(port),
        NODE_ENV: "development",
    });
    const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
        env,
        stdio: ["ignore", "ignore", "pipe"],
    });
    running.add(child);
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-2000);
    });
    const exited = new Promise<void>((resolve) => {
        child.once("exit", () => {
            running.delete(child);
            resolve();
        });
    });
    const baseUrl = `http://127.0.0.1:${String(port)}`;
    const handle: ServerHandle = {
        baseUrl,
        async stop() {
            if (child.exitCode !== null || child.signalCode !== null) return;
            child.kill("SIGTERM");
            const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
            await exited;
            clearTimeout(timer);
        },
    };
    const deadline = Date.now() + HEALTH_TIMEOUT_MS;
    for (;;) {
        if (child.exitCode !== null) throw new Error(`server exited early: ${stderr}`);
        try {
            const response = await fetch(`${baseUrl}/api/v1/health`);
            if (response.ok) return handle;
        } catch {
            // El servidor aún no escucha.
        }
        if (Date.now() > deadline) {
            await handle.stop();
            throw new Error(`server did not become healthy: ${stderr}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
}

async function cacheState(baseUrl: string): Promise<string> {
    const response = await fetch(`${baseUrl}/api/v1/health`);
    const body = (await response.json()) as { services?: { cache?: string } };
    return body.services?.cache ?? "unknown";
}

async function expectCacheState(baseUrl: string, expected: string, waitMs = 0): Promise<void> {
    const deadline = Date.now() + waitMs;
    let state = await cacheState(baseUrl);
    while (state !== expected && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        state = await cacheState(baseUrl);
    }
    if (state !== expected) throw new Error(`scenario aborted: services.cache is "${state}", expected "${expected}"`);
}

async function login(baseUrl: string, email: string, password: string): Promise<string> {
    const response = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
    });
    if (!response.ok) throw new Error(`login failed with status ${String(response.status)}`);
    const body = (await response.json()) as { accessToken?: string };
    if (!body.accessToken) throw new Error("login response has no accessToken");
    return body.accessToken;
}

async function redisReachable(redisUrl: string): Promise<boolean> {
    const parsed = new URL(redisUrl);
    return new Promise((resolve) => {
        const socket = connect({ host: parsed.hostname, port: Number(parsed.port || 6379) });
        socket.setTimeout(1000);
        socket.once("connect", () => {
            socket.destroy();
            resolve(true);
        });
        const fail = (): void => {
            socket.destroy();
            resolve(false);
        };
        socket.once("error", fail);
        socket.once("timeout", fail);
    });
}

function shell(command: string): Promise<unknown> {
    return run("sh", ["-c", command]);
}

const pct = (value: number): string => `${(value * 100).toFixed(0)} %`;

function renderReport(
    options: Options,
    results: readonly ScenarioResult[],
    notes: readonly string[],
    pg: string,
): string {
    const rows = results.map(({ scenario, listing, load }) => {
        const stats = summarizeLatencies(load.latenciesMs);
        const rps = load.durationMs > 0 ? (load.requests / load.durationMs) * 1000 : 0;
        const statuses = Object.entries(load.statuses)
            .map(([status, count]) => `${status}:${String(count)}`)
            .join(" ");
        return `| ${scenario} | ${listing} | ${String(load.requests)} | ${String(load.errors)} | ${stats.p50.toFixed(1)} | ${stats.p95.toFixed(1)} | ${stats.p99.toFixed(1)} | ${stats.max.toFixed(1)} | ${rps.toFixed(0)} | ${pct(hitRatio(load))} | ${statuses} |`;
    });
    return [
        `# Load report: ${options.label}`,
        "",
        `- profile: ${options.profile}; concurrency: ${String(options.concurrency)}; distinct URLs: ${String(options.urls)}; seed: ${String(options.seed)}; warm-up: ${String(WARMUP_REQUESTS)} discarded requests per run`,
        `- postgres: ${pg}; node: ${process.version}; cpu: ${os.cpus()[0].model.trim()} x${String(os.cpus().length)}; memory: ${String(Math.round(os.totalmem() / 1024 ** 3))} GB`,
        "- scenarios: A no cache; B cold cache (LRU only); C warm cache (LRU only); D warm cache with Redis; E Redis stopped mid-run (degradation)",
        ...notes.map((note) => `- ${note}`),
        "",
        "| Scenario | Listing | Requests | Errors | p50 ms | p95 ms | p99 ms | max ms | req/s | Hit ratio | Statuses |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
        ...rows,
        "",
        "Figures depend on the machine and are not transferable between machines.",
        "",
    ].join("\n");
}

async function main(): Promise<void> {
    const target = resolvePerfDatabase(process.env);
    const options = parseOptions(process.argv.slice(2), process.env);
    const password = process.env.PERF_USER_PASSWORD;
    if (password === undefined || password === "") throw new Error("PERF_USER_PASSWORD is required");

    const dataSource = await openPerfDataSource();
    let fixtures;
    let pg: string;
    try {
        fixtures = await loadFixtures(dataSource, options.profile);
        const [{ version }] = await dataSource.query<{ version: string }[]>("SELECT version()");
        pg = version.split(" on ")[0];
    } finally {
        await dataSource.destroy();
    }

    const planned = buildUrls(fixtures, options.seed, options.urls);
    const warmups = buildUrls(fixtures, options.seed + 1000, WARMUP_REQUESTS);
    const byListing = (listing: Listing, source: readonly PlannedUrl[] = planned): string[] =>
        source.filter((url) => url.listing === listing).map((url) => url.path);
    const listings: Listing[] = ["gastos", "liquidaciones"];
    const results: ScenarioResult[] = [];
    const notes: string[] = [];

    const measure = async (
        baseUrl: string,
        token: string,
        scenario: ScenarioId,
        listing: Listing,
        override: Partial<Parameters<typeof runLoad>[0]> = {},
    ): Promise<LoadResult> => {
        const urls = byListing(listing);
        const load = await runLoad({
            baseUrl,
            token,
            urls,
            concurrency: options.concurrency,
            requests: urls.length,
            warmup: WARMUP_REQUESTS,
            warmupUrls: byListing(listing, warmups),
            ...override,
        });
        results.push({ scenario, listing, load });
        return load;
    };

    const baseEnv = {
        JWT_SECRET: process.env.JWT_SECRET ?? "dev-only-jwt-secret-0123456789-abcdefghijklmnop",
    };

    const serverA = await startServer({ ...baseEnv, CACHE_ENABLED: "false" }, target.url);
    try {
        await expectCacheState(serverA.baseUrl, "disabled");
        const token = await login(serverA.baseUrl, fixtures.adminEmail, password);
        for (const listing of listings) {
            const urls = byListing(listing);
            await measure(serverA.baseUrl, token, "A", listing, { requests: urls.length * 2 });
        }
    } finally {
        await serverA.stop();
    }

    const serverB = await startServer({ ...baseEnv, CACHE_ENABLED: "true", CACHE_DEBUG_HEADER: "true" }, target.url);
    try {
        await expectCacheState(serverB.baseUrl, "degraded");
        const token = await login(serverB.baseUrl, fixtures.adminEmail, password);
        for (const listing of listings) await measure(serverB.baseUrl, token, "B", listing);
        for (const listing of listings) await measure(serverB.baseUrl, token, "C", listing, { warmup: 0 });
    } finally {
        await serverB.stop();
    }

    const redisUrl = process.env.PERF_REDIS_URL ?? "redis://localhost:6379";
    const stopRedis = process.env.PERF_REDIS_STOP ?? "docker compose --env-file .env -f docker-compose.yml stop redis";
    const startRedis =
        process.env.PERF_REDIS_START ?? "docker compose --env-file .env -f docker-compose.yml start redis";
    if (!(await redisReachable(redisUrl))) {
        notes.push("scenarios D and E were skipped: Redis is not reachable (start it with npm run redis:up)");
        console.warn("WARNING: scenarios D and E skipped because Redis is not reachable");
    } else {
        const serverD = await startServer(
            { ...baseEnv, CACHE_ENABLED: "true", CACHE_DEBUG_HEADER: "true", REDIS_URL: redisUrl },
            target.url,
        );
        const redis = { stopped: false };
        try {
            await expectCacheState(serverD.baseUrl, "up", 10_000);
            const token = await login(serverD.baseUrl, fixtures.adminEmail, password);
            for (const listing of listings) {
                await runLoad({
                    baseUrl: serverD.baseUrl,
                    token,
                    urls: byListing(listing),
                    concurrency: options.concurrency,
                    requests: byListing(listing).length,
                    warmup: 0,
                });
            }
            for (const listing of listings) await measure(serverD.baseUrl, token, "D", listing, { warmup: 0 });

            for (const listing of listings) {
                const urls = byListing(listing);
                let calls = 0;
                let stopping: Promise<unknown> | undefined;
                const trigger = listing === "gastos";
                await measure(serverD.baseUrl, token, "E", listing, {
                    warmup: 0,
                    fetchImpl: (input: string | URL | Request, init?: RequestInit) => {
                        calls += 1;
                        if (trigger && calls === Math.floor(urls.length / 2) && !stopping) {
                            redis.stopped = true;
                            stopping = shell(stopRedis);
                        }
                        return fetch(input, init);
                    },
                });
                await stopping;
            }
            notes.push("scenario E: Redis stopped halfway through the gastos run and kept down for liquidaciones");
        } finally {
            if (redis.stopped) await shell(startRedis).catch(() => undefined);
            await serverD.stop();
        }
    }

    const outPath = path.join("perf", "reports", `${options.label}-load.md`);
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, renderReport(options, results, notes, pg));
    console.log(`wrote ${outPath}`);
    for (const { scenario, listing, load } of results) {
        const stats = summarizeLatencies(load.latenciesMs);
        console.log(
            `${scenario} ${listing}: ${String(load.requests)} requests, ${String(load.errors)} errors, p50 ${stats.p50.toFixed(1)} p95 ${stats.p95.toFixed(1)} p99 ${stats.p99.toFixed(1)} ms, hit ${pct(hitRatio(load))}`,
        );
    }
    if (options.assert) {
        const failures = evaluateAssertions(results);
        if (failures.length > 0) {
            console.error(failures.join("\n"));
            process.exit(1);
        }
    }
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
});
