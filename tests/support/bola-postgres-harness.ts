import { randomUUID } from "node:crypto";
import { ExpenseCategory } from "../../src/domain/entities/expense-category.js";
import { User } from "../../src/domain/entities/user.js";
import type { UserRole } from "../../src/domain/enums.js";
import { BASE_CATALOG_CREATED_AT, BASE_EXPENSE_CATEGORIES } from "../../src/domain/expense-category-catalog.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { openTestDataSource, resetTables } from "../integration/postgres-test-support.js";
import { fakeClock, serve, testJwtConfig } from "./auth-support.js";
import { perCellAccountEmail } from "./bola-throttle.js";
import type { BolaHarness } from "./bola-world.js";
import { dormantProjection } from "./dormant-projection.js";
import { fastPasswordHasher } from "./hasher-support.js";

export interface BolaPostgres {
    harness: BolaHarness;
    close: () => Promise<void>;
}

export async function openBolaPostgres(): Promise<BolaPostgres> {
    const clock = fakeClock();
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: clock.now });
    const dataSource = await openTestDataSource();
    await resetTables(dataSource);
    const repos = createPostgresRepositories(dataSource);
    for (const category of BASE_EXPENSE_CATEGORIES) {
        await repos.expenseCategoryRepository.save(
            ExpenseCategory.restore({
                ...category,
                createdAt: BASE_CATALOG_CREATED_AT,
                updatedAt: BASE_CATALOG_CREATED_AT,
            }),
        );
    }
    const throttles = perCellAccountEmail();
    const running = await serve(
        createApp({
            computePool: new InlineComputePool(),
            ...repos,
            ...dormantProjection(repos),
            requestLogging: false,
            accountEmail: throttles.accountEmail,
            auth: {
                userRepository: repos.userRepository,
                passwordHasher: fastPasswordHasher(),
                tokenService,
                now: clock.now,
            },
        }),
    );
    const harness: BolaHarness = {
        send: (method, path, options = {}) =>
            fetch(`${running.baseURL}${path}`, {
                method,
                headers: {
                    ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
                    ...(options.body !== undefined || options.rawBody !== undefined
                        ? { "content-type": "application/json" }
                        : {}),
                },
                body: options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
            }),
        addUser: async (role: UserRole, email?: string) => {
            const user = User.create({
                id: randomUUID(),
                email: email ?? `user-${randomUUID().slice(0, 8)}@example.test`,
                passwordHash: "not-a-real-hash",
                name: "Test User",
                role,
            });
            await repos.userRepository.save(user);
            return user;
        },
        tokenOf: async (user) => (await tokenService.sign(user.id)).accessToken,
        repos,
        resetThrottles: throttles.reset,
    };
    return {
        harness,
        close: async () => {
            await running.close();
            await dataSource.destroy();
        },
    };
}
