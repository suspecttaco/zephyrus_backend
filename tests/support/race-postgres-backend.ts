import { randomUUID } from "node:crypto";
import { User } from "../../src/domain/entities/user.js";
import { UserRole } from "../../src/domain/enums.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { seedFixtures } from "../contracts/fixtures.js";
import { fakeClock, serve, testJwtConfig } from "./auth-support.js";
import { degradedLocks } from "./degraded-locks.js";
import { dormantProjection } from "./dormant-projection.js";
import { fastPasswordHasher } from "./hasher-support.js";
import { v1Routes } from "./race-scenarios.js";
import type { RaceBackend, RaceBackendFactory, Reply } from "./race-scenarios.js";
import type { DataSource } from "typeorm";

async function readReply(response: Response): Promise<Reply> {
    const text = await response.text();
    const isJson = (response.headers.get("content-type") ?? "").includes("json");
    return { status: response.status, body: text && isJson ? (JSON.parse(text) as Reply["body"]) : {} };
}

// PostgreSQL de pruebas con el pool de 5 conexiones: una rafaga de 10 peticiones siempre es mayor que el pool.
export const postgresRaceBackend =
    (openDataSource: () => Promise<DataSource>): RaceBackendFactory =>
    async ({ degradeLocks }): Promise<RaceBackend> => {
        const dataSource = await openDataSource();
        let retries = 0;
        const real = createPostgresRepositories(dataSource, {
            unitOfWork: {
                sleep: () => {
                    retries += 1;
                    return Promise.resolve();
                },
            },
        });
        await seedFixtures(real);
        const repos = degradeLocks ? degradedLocks(real) : real;
        const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: fakeClock().now });
        const running = await serve(
            createApp({
                computePool: new InlineComputePool(),
                ...repos,
                ...dormantProjection(repos),
                requestLogging: false,
                auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
            }),
        );
        return {
            harness: {
                repos,
                routes: v1Routes,
                retries: () => retries,
                send: async (method, path, options = {}) =>
                    readReply(
                        await fetch(`${running.baseURL}${path}`, {
                            method,
                            headers: {
                                ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
                                ...(options.body === undefined ? {} : { "content-type": "application/json" }),
                            },
                            body: options.body === undefined ? undefined : JSON.stringify(options.body),
                        }),
                    ),
                addUser: async (role = UserRole.MEMBER) => {
                    const user = User.create({
                        id: randomUUID(),
                        email: `user-${randomUUID().slice(0, 8)}@example.test`,
                        passwordHash: "not-a-real-hash",
                        name: "Test User",
                        role,
                    });
                    await repos.userRepository.save(user);
                    return { id: user.id, token: (await tokenService.sign(user.id)).accessToken };
                },
            },
            close: async () => {
                await running.close();
                await dataSource.destroy();
            },
        };
    };
