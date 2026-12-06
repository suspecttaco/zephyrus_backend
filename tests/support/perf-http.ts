import type { Server } from "node:http";
import type { StatementLog } from "../../scripts/perf/database.js";
import { loadCacheConfig } from "../../src/infrastructure/cache/cache-config.js";
import { createCacheLayer, type CacheLayer } from "../../src/infrastructure/cache/index.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, testJwtConfig } from "./auth-support.js";
import { fastPasswordHasher } from "./hasher-support.js";
import type { SeededPerf } from "./perf-support.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";

const CONTROL_STATEMENT = /^\s*(BEGIN|COMMIT|ROLLBACK|START TRANSACTION|SET)\b/i;

export interface PerfResponse {
    status: number;
    body: unknown;
    statements: StatementLog[];
    dataStatements: StatementLog[];
}

export interface PerfApi {
    layer: CacheLayer;
    get(path: string): Promise<PerfResponse>;
    close(): Promise<void>;
}

export async function startPerfApi(perf: SeededPerf, options: { cache: boolean }): Promise<PerfApi> {
    const repos = createPostgresRepositories(perf.observedSource);
    const layer = createCacheLayer({
        persistence: repos,
        config: loadCacheConfig({ CACHE_ENABLED: options.cache ? "true" : "false" }),
        warn: () => undefined,
    });
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: fakeClock().now });
    const app = createApp({
        computePool: new InlineComputePool(),
        ...repos,
        ...layer.repositories,
        unitOfWork: layer.unitOfWork,
        requestLogging: false,
        auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
    });
    const server: Server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
    });
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("failed to bind test server");
    const baseUrl = `http://127.0.0.1:${String(address.port)}`;
    const { accessToken } = await tokenService.sign(perf.fixtures.adminUserId);

    return {
        layer,
        async get(path) {
            const { result, statements } = await perf.recorder.record(async () => {
                const response = await fetch(`${baseUrl}${path}`, {
                    headers: { authorization: `Bearer ${accessToken}` },
                });
                return { status: response.status, body: await response.json() };
            });
            const live = statements.filter((statement) => !CONTROL_STATEMENT.test(statement.query));
            return {
                ...result,
                statements: live,
                dataStatements: live.filter((statement) =>
                    /\bFROM\s+"?(gastos|liquidaciones)\b/i.test(statement.query),
                ),
            };
        },
        close: () =>
            new Promise<void>((resolve) => {
                server.close(() => {
                    resolve();
                });
                server.closeAllConnections();
            }),
    };
}
