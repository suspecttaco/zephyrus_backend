import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { DataSource } from "typeorm";
import type { Budget } from "../../src/domain/entities/budget.js";
import type { IBudgetRepository } from "../../src/domain/repositories/budget-repository.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, testJwtConfig } from "../support/auth-support.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID } from "../contracts/fixtures.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";

const OTHER_CATEGORY_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const BARRIER_MS = 600;

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

beforeEach(async () => {
    await createPostgresBackend(dataSource);
    await dataSource.query(
        `INSERT INTO categorias_gasto (id, nombre, creado_en, actualizado_en) VALUES ($1, 'Otra categoria', now(), now())`,
        [OTHER_CATEGORY_ID],
    );
});

const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

function budgetBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        groupId: DEMO_GROUP_ID,
        categoryId: FIXTURE_CATEGORY_ID,
        limitAmountInCents: 50_000,
        periodStart: "2026-11-01T06:00:00.000Z",
        periodEnd: "2026-12-01T06:00:00.000Z",
        ...overrides,
    };
}

async function countBudgets(): Promise<number> {
    const rows = await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM presupuestos`);
    return Number(rows[0].total);
}

interface Api {
    post: (body: Record<string, unknown>) => Promise<number>;
    close: () => Promise<void>;
}

async function startApi(
    wrap: (inner: IBudgetRepository) => IBudgetRepository = (inner) => inner,
    { householdLock = true } = {},
): Promise<Api> {
    const repos = createPostgresRepositories(dataSource);
    if (!householdLock) repos.groupRepository.lockForUpdate = () => Promise.resolve();
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: fakeClock().now });
    const app = createApp({
        computePool: new InlineComputePool(),
        ...repos,
        ...dormantProjection(repos),
        budgetRepository: wrap(repos.budgetRepository),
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
    const { accessToken } = await tokenService.sign(DEMO_USER_ID);
    return {
        post: async (body) => {
            const response = await fetch(`http://127.0.0.1:${String(address.port)}/api/v1/presupuestos`, {
                method: "POST",
                headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
                body: JSON.stringify(body),
            });
            await response.arrayBuffer();
            return response.status;
        },
        close: async () => {
            await new Promise<void>((resolve) => {
                server.close(() => {
                    resolve();
                });
                server.closeAllConnections();
            });
        },
    };
}

// Detiene cada alta justo después de comprobar el solape para que todas hayan visto el periodo libre antes de que
// ninguna lo ocupe; el temporizador evita el bloqueo mutuo cuando el candado sí serializa.
function withBarrier(inner: IBudgetRepository, options: { lock: boolean; parties: number }): IBudgetRepository {
    let arrived = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    return {
        findById: (id) => inner.findById(id),
        search: (query) => inner.search(query),
        save: (budget: Budget) => inner.save(budget),
        lockForCreation: (groupId, categoryId) =>
            options.lock ? inner.lockForCreation(groupId, categoryId) : Promise.resolve(),
        findOverlapping: async (groupId, categoryId, from, to) => {
            const found = await inner.findOverlapping(groupId, categoryId, from, to);
            arrived += 1;
            if (arrived >= options.parties) release();
            await Promise.race([gate, sleep(BARRIER_MS)]);
            return found;
        },
    };
}

void test("R5: dos altas solapadas simultáneas dan un 201 y un 409 con una sola fila (candado de asesoría)", async () => {
    const api = await startApi();
    try {
        const statuses = await Promise.all([api.post(budgetBody()), api.post(budgetBody())]);
        assert.deepEqual([...statuses].sort(), [201, 409]);
        assert.equal(await countBudgets(), 1);
    } finally {
        await api.close();
    }
});

void test("R5: ocho altas con periodos solapados distintos dan exactamente un 201, siete 409 y ningún 500", async () => {
    const api = await startApi();
    try {
        const starts = Array.from(
            { length: 8 },
            (_, index) => `2026-11-${String(1 + index * 2).padStart(2, "0")}T06:00:00.000Z`,
        );
        const statuses = await Promise.all(starts.map((periodStart) => api.post(budgetBody({ periodStart }))));
        assert.equal(statuses.filter((status) => status === 201).length, 1, statuses.join(","));
        assert.equal(statuses.filter((status) => status === 409).length, 7, statuses.join(","));
        assert.equal(await countBudgets(), 1);
    } finally {
        await api.close();
    }
});

void test("R5: altas simultáneas de periodos que no se solapan o de otra categoría prosperan todas", async () => {
    const api = await startApi();
    try {
        const statuses = await Promise.all([
            api.post(budgetBody()),
            api.post(budgetBody({ periodStart: "2026-12-01T06:00:00.000Z", periodEnd: "2027-01-01T06:00:00.000Z" })),
            api.post(budgetBody({ categoryId: OTHER_CATEGORY_ID })),
        ]);
        assert.deepEqual(statuses, [201, 201, 201]);
        assert.equal(await countBudgets(), 3);
    } finally {
        await api.close();
    }
});

void test("control: sin el candado, la misma carrera deja dos presupuestos solapados", async () => {
    const api = await startApi((inner) => withBarrier(inner, { lock: false, parties: 2 }), {
        householdLock: false,
    });
    try {
        const statuses = await Promise.all([api.post(budgetBody()), api.post(budgetBody())]);
        assert.deepEqual(statuses, [201, 201]);
        assert.equal(await countBudgets(), 2);
    } finally {
        await api.close();
    }
});

void test("con el candado, la barrera no logra que ambas altas vean el periodo libre", async () => {
    const api = await startApi((inner) => withBarrier(inner, { lock: true, parties: 2 }));
    try {
        const statuses = await Promise.all([api.post(budgetBody()), api.post(budgetBody())]);
        assert.deepEqual([...statuses].sort(), [201, 409]);
        assert.equal(await countBudgets(), 1);
    } finally {
        await api.close();
    }
});

void test("el candado bloquea a quien pide la misma clave hasta confirmar y no a otra categoría", async () => {
    const repos = createPostgresRepositories(dataSource);
    const events: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    let held!: () => void;
    const holding = new Promise<void>((resolve) => {
        held = resolve;
    });

    const first = repos.unitOfWork.run(async () => {
        await repos.budgetRepository.lockForCreation(DEMO_GROUP_ID, FIXTURE_CATEGORY_ID);
        events.push("a:locked");
        held();
        await gate;
        events.push("a:commit");
    });
    await holding;

    const other = repos.unitOfWork.run(async () => {
        await repos.budgetRepository.lockForCreation(DEMO_GROUP_ID, OTHER_CATEGORY_ID);
        events.push("c:locked");
    });
    const same = repos.unitOfWork.run(async () => {
        await repos.budgetRepository.lockForCreation(DEMO_GROUP_ID, FIXTURE_CATEGORY_ID);
        events.push("b:locked");
    });

    await other;
    await sleep(400);
    assert.deepEqual(events, ["a:locked", "c:locked"]);
    release();
    await Promise.all([first, same]);
    assert.deepEqual(events, ["a:locked", "c:locked", "a:commit", "b:locked"]);
});
