import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { DomainEventBus } from "../../src/application/domain-event-bus.js";
import { HouseholdProjectionRunner } from "../../src/application/projections/household-projection-runner.js";
import { ExpenseCategory } from "../../src/domain/entities/expense-category.js";
import { User } from "../../src/domain/entities/user.js";
import { UserRole } from "../../src/domain/enums.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, serve, testJwtConfig } from "../support/auth-support.js";
import type { RunningApp } from "../support/auth-support.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { oracleSummary } from "../support/household-summary-oracle.js";
import {
    WINDOW,
    assertSummariesMatch,
    createExpense,
    createSettlement,
    day,
    runDeterministicScenario,
    runRandomSequence,
} from "../support/summary-scenario.js";
import type { Household, Person, ScenarioEnv } from "../support/summary-scenario.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { joinByInvitation } from "../support/invitations.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

interface World {
    env: ScenarioEnv;
    runner: HouseholdProjectionRunner;
    households: Household[];
    repos: ReturnType<typeof createPostgresRepositories>;
    close(): Promise<void>;
}

async function world(householdCount: number): Promise<World> {
    await createPostgresBackend(dataSource);
    const repos = createPostgresRepositories(dataSource);
    const clock = fakeClock();
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: clock.now });
    const runner = new HouseholdProjectionRunner({
        events: repos.eventRepository,
        projection: repos.householdProjectionRepository,
        unitOfWork: repos.unitOfWork,
        batchSize: 7,
    });
    const running: RunningApp = await serve(
        createApp({
            computePool: new InlineComputePool(),
            ...repos,
            requestLogging: false,
            eventBus: new DomainEventBus(),
            projectionRunner: runner,
            auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
        }),
    );
    for (const name of ["Alimentos", "Servicios", "Transporte"]) {
        await repos.expenseCategoryRepository.save(ExpenseCategory.create({ id: randomUUID(), name }));
    }
    const categories = (await repos.expenseCategoryRepository.list({ page: 1, limit: 50 })).items
        .filter((category) => category.name !== "Categoria de prueba")
        .map((category) => category.id);

    const env: ScenarioEnv = {
        call: async (method, path, who, body) => {
            const response = await fetch(`${running.baseURL}${path}`, {
                method,
                headers: {
                    ...(who ? { authorization: `Bearer ${who.token}` } : {}),
                    ...(body === undefined ? {} : { "content-type": "application/json" }),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
            const text = await response.text();
            return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
        },
        categories,
        settle: () => runner.idle(),
        rebuild: async () => {
            await runner.rebuild();
        },
        repos,
    };

    const person = async (label: string): Promise<Person> => {
        const user = User.create({
            id: randomUUID(),
            email: `${label}-${randomUUID()}@example.test`,
            passwordHash: "not-a-real-hash",
            name: label,
            role: UserRole.MEMBER,
        });
        await repos.userRepository.save(user);
        return { id: user.id, token: (await tokenService.sign(user.id)).accessToken };
    };
    const households: Household[] = [];
    for (let index = 0; index < householdCount; index += 1) {
        const [ana, beto, carla, dani] = [
            await person("ana"),
            await person("beto"),
            await person("carla"),
            await person("dani"),
        ];
        const group = await env.call("POST", "/api/v1/grupohogares", ana, { name: `Casa ${String(index)}` });
        assert.equal(group.status, 201, JSON.stringify(group.body));
        const groupId = String(group.body.id);
        for (const member of [beto, carla, dani]) {
            await joinByInvitation(
                (path, body) => env.call("POST", path, ana, body),
                (path, body) => env.call("POST", path, member, body),
                groupId,
            );
        }
        households.push({ groupId, ana, beto, carla, dani });
    }
    return {
        env,
        runner,
        households,
        repos,
        close: async () => {
            await running.close();
            await runner.stop();
        },
    };
}

void test("R9: sobre Postgres el escenario determinista da la proyeccion igual al oraculo tras cada fase y tras rebuild", async () => {
    const w = await world(2);
    try {
        assert.equal(w.env.categories.length, 3);
        await runDeterministicScenario(w.env, [w.households[0], w.households[1]]);
    } finally {
        await w.close();
    }
});

void test("R9: sobre Postgres una secuencia pseudoaleatoria con semilla fija mantiene la igualdad con el oraculo y con rebuild", async () => {
    const w = await world(2);
    try {
        const run = await runRandomSequence(w.env, w.households, { seed: 20_261_121, operations: 70, checkEvery: 14 });
        assert.ok(run.created >= 15, JSON.stringify(run));
        assert.ok(run.settlements >= 4, JSON.stringify(run));
        await w.env.rebuild();
        await assertSummariesMatch(w.env, w.households, "tras rebuild");
    } finally {
        await w.close();
    }
});

void test("R9: con escritores concurrentes un lector verifica en cada lectura sum(byCategory) == sum(byPayer) == total y al final coincide con el oraculo y con rebuild", async () => {
    const w = await world(2);
    try {
        const [first, second] = w.households;
        const state = { writing: true };
        let reads = 0;
        const violations: string[] = [];
        const checkRead = (
            label: string,
            expenses: { count: number; totalInCents: number; byCategory: Bucket[]; byPayer: Bucket[] },
        ) => {
            const sum = (items: Bucket[], key: "totalInCents" | "count") =>
                items.reduce((acc, item) => acc + item[key], 0);
            if (
                sum(expenses.byCategory, "totalInCents") !== expenses.totalInCents ||
                sum(expenses.byPayer, "totalInCents") !== expenses.totalInCents ||
                sum(expenses.byCategory, "count") !== expenses.count ||
                sum(expenses.byPayer, "count") !== expenses.count
            ) {
                violations.push(`${label} ${JSON.stringify(expenses)}`);
            }
            reads += 1;
        };
        const reader = (async () => {
            while (state.writing) {
                for (const h of w.households) {
                    const stored = await w.repos.householdProjectionRepository.summarize(h.groupId, {});
                    checkRead("almacen", stored.expenses);
                    const reply = await w.env.call("GET", `/api/v1/grupos/${h.groupId}/resumen`, h.ana);
                    assert.equal(reply.status, 200);
                    checkRead("http", (reply.body.data as { expenses: Parameters<typeof checkRead>[1] }).expenses);
                }
            }
        })();

        const writers: Promise<unknown>[] = [];
        for (let index = 0; index < 30; index += 1) {
            const h = index % 2 === 0 ? first : second;
            const payer = [h.ana, h.carla, h.dani][index % 3];
            writers.push(
                createExpense(
                    w.env,
                    h,
                    payer,
                    10 + index * 7,
                    w.env.categories[index % w.env.categories.length],
                    day(1 + (index % 28)),
                ),
            );
            if (index % 5 === 0) writers.push(createSettlement(w.env, h, 5 + index));
        }
        await Promise.all(writers);
        state.writing = false;
        await reader;
        assert.deepEqual(violations, []);
        assert.ok(reads >= 4, `solo ${String(reads)} lecturas`);

        await assertSummariesMatch(w.env, w.households, "tras escritores concurrentes");
        const before = await oracleSummary(w.env.repos, first.groupId, {
            from: new Date(WINDOW.from),
            to: new Date(WINDOW.to),
        });
        assert.ok(before.expenses.count > 0);
        await w.env.rebuild();
        await assertSummariesMatch(w.env, w.households, "tras rebuild");
        assert.equal(
            await w.repos.householdProjectionRepository.checkpoint(),
            (await w.repos.eventRepository.readAfter(0, 100_000)).at(-1)?.sequence,
        );
    } finally {
        await w.close();
    }
});

interface Bucket {
    count: number;
    totalInCents: number;
}
