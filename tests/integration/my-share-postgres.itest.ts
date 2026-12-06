import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { ExpenseCategory } from "../../src/domain/entities/expense-category.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { Group } from "../../src/domain/entities/group.js";
import { User } from "../../src/domain/entities/user.js";
import { BASE_EXPENSE_CATEGORIES } from "../../src/domain/expense-category-catalog.js";
import { GroupRole, UserRole } from "../../src/domain/enums.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, serve, testJwtConfig } from "../support/auth-support.js";
import type { RunningApp } from "../support/auth-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import type { Actor, Body, EntitiesApp } from "../support/entities-support.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { myShareWorld } from "../support/my-share-http.js";
import type { MyShareWorld } from "../support/my-share-http.js";
import { assertReconciled, runStory } from "../support/my-share-story.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";

const clock = fakeClock();
const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: clock.now });

let dataSource: DataSource;
let running: RunningApp;
let repos: ReturnType<typeof createPostgresRepositories>;

before(async () => {
    dataSource = await openTestDataSource();
    await resetTables(dataSource);
    repos = createPostgresRepositories(dataSource);
    for (const category of BASE_EXPENSE_CATEGORIES)
        await repos.expenseCategoryRepository.save(ExpenseCategory.create(category));
    running = await serve(
        createApp({
            computePool: new InlineComputePool(),
            ...repos,
            ...dormantProjection(repos),
            requestLogging: false,
            auth: {
                userRepository: repos.userRepository,
                passwordHasher: fastPasswordHasher(),
                tokenService,
                now: clock.now,
            },
        }),
    );
});

after(async () => {
    await running.close();
    await dataSource.destroy();
});

// Adaptador minimo de EntitiesApp sobre los repositorios de PostgreSQL: lo unico que usa el mundo de mi-parte.
function postgresApp(): EntitiesApp {
    type Used = Pick<EntitiesApp, "actor" | "call" | "close" | "firstCategoryId" | "seedGroup">;
    const actor = async (role: UserRole = UserRole.MEMBER): Promise<Actor> => {
        const user = User.create({
            id: randomUUID(),
            email: `u-${randomUUID().slice(0, 12)}@example.test`,
            passwordHash: "not-a-real-hash",
            name: "Test User",
            role,
        });
        await repos.userRepository.save(user);
        return { user, token: (await tokenService.sign(user.id)).accessToken };
    };
    const call: EntitiesApp["call"] = async (method, path, who, body, headers) => {
        const response = await fetch(`${running.baseURL}${path}`, {
            method,
            headers: {
                ...headers,
                ...(who ? { authorization: `Bearer ${who.token}` } : {}),
                ...(body === undefined ? {} : { "content-type": "application/json" }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        const isJson = (response.headers.get("content-type") ?? "").includes("json");
        return {
            status: response.status,
            headers: response.headers,
            body: text && isJson ? (JSON.parse(text) as Body) : {},
        };
    };
    const used: Used = {
        actor,
        call,
        close: () => Promise.resolve(),
        firstCategoryId: () => Promise.resolve(BASE_EXPENSE_CATEGORIES[0].id),
        seedGroup: async (owner, members = []) => {
            const group = Group.create({ id: randomUUID(), name: "Casa", createdBy: owner.id });
            await repos.groupRepository.save(group);
            await repos.groupMembershipRepository.save(
                new GroupMembership({ groupId: group.id, userId: owner.id, role: GroupRole.GROUP_ADMIN }),
            );
            for (const [user, role] of members) {
                await repos.groupMembershipRepository.save(
                    new GroupMembership({ groupId: group.id, userId: user.id, role }),
                );
            }
            return group;
        },
    };
    return used as EntitiesApp;
}

const newWorld = (): Promise<MyShareWorld> => myShareWorld(postgresApp());

void test("R19: la migracion deja la columna, la llave foranea y el indice parcial del vinculo gasto-lista", async () => {
    const [column] = await dataSource.query<{ is_nullable: string }[]>(
        `SELECT is_nullable FROM information_schema.columns WHERE table_name = 'gastos' AND column_name = 'lista_compras_id'`,
    );
    assert.equal(column.is_nullable, "YES");
    const [fk] = await dataSource.query<{ confdeltype: string }[]>(
        `SELECT confdeltype FROM pg_constraint WHERE conname = 'fk_gastos_lista_compras'`,
    );
    assert.equal(fk.confdeltype, "r");
    const [index] = await dataSource.query<{ indexdef: string }[]>(
        `SELECT indexdef FROM pg_indexes WHERE indexname = 'ix_gastos_lista_compras'`,
    );
    assert.match(index.indexdef, /WHERE \(lista_compras_id IS NOT NULL\)/);
});

void test("R19: el vinculo se guarda y se lee por HTTP sobre PostgreSQL, y una lista ajena se rechaza", async () => {
    const world = await newWorld();
    const list = await world.shoppingList();
    const created = await world.expense(world.ana, [[world.ana, 400]], { shoppingListId: list });
    assert.equal(created.shoppingListId, list);
    const read = await world.app.call("GET", `/api/v1/gastos/${String(created.id)}`, world.ana);
    assert.equal(read.body.shoppingListId, list);
    const stranger = await world.app.call("POST", "/api/v1/gastos", world.ana, {
        groupId: world.group.id,
        categoryId: world.categoryId,
        description: "x",
        amountInCents: 100,
        split: [{ userId: world.ana.user.id, amountInCents: 100 }],
        shoppingListId: randomUUID(),
    });
    assert.equal(stranger.status, 422);
});

void test("R2/R3/R4/R10: el escenario numerico de design.md da +4000 y cuadra con los saldos sobre PostgreSQL", async () => {
    const world = await newWorld();
    await world.designScenario();
    const summary = await world.data(world.ana);
    assert.equal(summary.netInCents, 4000);
    assert.equal(summary.reconciled, true);
    const byOrigin = new Map(
        (summary.byOrigin as { origin: string; netInCents: number }[]).map((entry) => [entry.origin, entry.netInCents]),
    );
    assert.deepEqual(Object.fromEntries(byOrigin), {
        EXPENSE: 6000,
        SHOPPING_LIST: -1500,
        UTILITY: -1000,
        HOUSEHOLD_DEBT: 2000,
        LOAN: -1000,
        PAYMENT: -500,
    });
    await assertReconciled(world, "design");
});

for (const seed of [11, 12, 13]) {
    void test(`R10: historia sembrada ${String(seed)} sobre PostgreSQL: cada linea y neto cuadran con /balances y /balance`, async () => {
        const world = await newWorld();
        await runStory(world, seed, 40, { checkEvery: 5 });
        await assertReconciled(world, `pg-${String(seed)}`);
    });
}

void test("R11: bajo escrituras concurrentes ninguna lectura de mi-parte falla y al asentarse reconciled es true", async () => {
    const world = await newWorld();
    await world.designScenario();
    const writes = Array.from({ length: 12 }, (_, index) =>
        world.expense(index % 2 === 0 ? world.beto : world.carla, [
            [world.ana, 100 + index],
            [world.dora, 200],
        ]),
    );
    const reads = Array.from({ length: 24 }, () => world.summary(world.ana));
    const [, replies] = await Promise.all([Promise.all(writes), Promise.all(reads)]);
    assert.ok(replies.every((reply) => reply.status === 200));
    const settled = await world.data(world.ana);
    assert.equal(settled.reconciled, true);
    await assertReconciled(world, "concurrent");
});
