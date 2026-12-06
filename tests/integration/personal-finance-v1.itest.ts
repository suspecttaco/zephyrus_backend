import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { Account } from "../../src/domain/entities/account.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { User } from "../../src/domain/entities/user.js";
import { AccountType, MovementType, UserRole } from "../../src/domain/enums.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { loadRedisConfig } from "../../src/infrastructure/connections/redis-config.js";
import { createRedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { Singleton } from "../../src/infrastructure/connections/singleton.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { RedisTokenRevocationStore } from "../../src/infrastructure/security/redis-token-revocation-store.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, serve, testJwtConfig, tokenIdOf } from "../support/auth-support.js";
import type { RunningApp } from "../support/auth-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { seedFixtures } from "../contracts/fixtures.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";
const clock = fakeClock();
const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: clock.now });

let dataSource: DataSource;
let repos: ReturnType<typeof createPostgresRepositories>;
let running: RunningApp;
let redis: Singleton<RedisConnection>;
const revoked: string[] = [];

before(async () => {
    dataSource = await openTestDataSource();
    await resetTables(dataSource);
    repos = createPostgresRepositories(dataSource);
    await seedFixtures(repos);
    const config = loadRedisConfig({ REDIS_URL });
    if (!config.enabled) throw new Error("TEST_REDIS_URL must not be empty");
    redis = createRedisConnection(config);
    const deadline = Date.now() + 5000;
    while (redis.get().state() !== "up") {
        if (Date.now() > deadline) throw new Error("redis did not become ready");
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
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
                tokenRevocations: new RedisTokenRevocationStore(redis.get()),
                now: clock.now,
            },
        }),
    );
});

after(async () => {
    await running.close();
    for (const jti of revoked) await redis.get().eval("return redis.call('DEL', KEYS[1])", 1, `auth:revoked:${jti}`);
    await redis.close();
    await dataSource.destroy();
});

interface Person {
    id: string;
    token: string;
}

async function person(role: UserRole = UserRole.MEMBER): Promise<Person> {
    const user = User.create({
        id: randomUUID(),
        email: `pf-${randomUUID().slice(0, 8)}@example.test`,
        passwordHash: "not-a-real-hash",
        name: "Test User",
        role,
    });
    await repos.userRepository.save(user);
    return { id: user.id, token: (await tokenService.sign(user.id)).accessToken };
}

async function api(who: Person | null, method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(`${running.baseURL}/api/v1${path}`, {
        method,
        headers: {
            ...(who ? { authorization: `Bearer ${who.token}` } : {}),
            ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

async function json(response: Response): Promise<Record<string, unknown>> {
    return (await response.json()) as Record<string, unknown>;
}

interface Fixture {
    owner: Person;
    account: string;
    other: string;
    movement: string;
    card: string;
    purchase: string;
}

async function fixture(): Promise<Fixture> {
    const owner = await person();
    const make = async (body: unknown): Promise<string> => {
        const created = await api(owner, "POST", "/accounts", body);
        assert.equal(created.status, 201);
        return String((await json(created)).id);
    };
    const account = await make({ name: "Cartera", type: "CASH" });
    const other = await make({ name: "Ahorro", type: "DEBIT" });
    const income = await api(owner, "POST", `/accounts/${account}/movements`, {
        type: "INCOME",
        amountInCents: 10_000,
        description: "Nomina",
    });
    assert.equal(income.status, 201);
    const card = Account.create({
        id: randomUUID(),
        userId: owner.id,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 100_000,
        cutOffDay: 10,
    });
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: card.id,
        description: "Laptop",
        totalAmountInCents: 12_000,
        totalInstallments: 12,
        monthlyPaymentInCents: 1_000,
    });
    card.reserveCredit(purchase.remainingDebt);
    await repos.accountRepository.save(card);
    await repos.installmentPurchaseRepository.save(purchase);
    await repos.movementRepository.save(
        Movement.create({
            id: randomUUID(),
            accountId: card.id,
            type: MovementType.EXPENSE,
            amountInCents: 1_000,
            description: "Laptop 1/12",
            installmentPurchaseId: purchase.id,
        }),
    );
    return { owner, account, other, movement: String((await json(income)).id), card: card.id, purchase: purchase.id };
}

void test("R3: las 11 rutas personales cumplen su flujo de éxito sobre PostgreSQL sin ningún 5xx", async () => {
    const f = await fixture();
    const seen: number[] = [];
    const call = async (
        method: string,
        path: string,
        body: unknown,
        expected: number,
    ): Promise<Record<string, unknown>> => {
        const response = await api(f.owner, method, path, body);
        seen.push(response.status);
        assert.equal(response.status, expected, `${method} ${path} ${await response.clone().text()}`);
        return response.status === 204 ? {} : json(response);
    };
    const movements = `/accounts/${f.account}/movements`;
    assert.equal(((await call("GET", "/accounts", undefined, 200)) as unknown as unknown[]).length, 3);
    assert.equal((await call("GET", `/accounts/${f.account}`, undefined, 200)).balanceInCents, 10_000);
    assert.equal((await call("PUT", `/accounts/${f.account}`, { name: "Renombrada" }, 200)).name, "Renombrada");
    const edited = await call(
        "PUT",
        `${movements}/${f.movement}`,
        {
            type: "INCOME",
            amountInCents: 12_000,
            accountId: f.account,
            description: "Nomina",
            date: "2026-11-05T10:00:00.000Z",
        },
        200,
    );
    assert.equal(edited.amountInCents, 12_000);
    assert.equal((await call("GET", `/accounts/${f.account}`, undefined, 200)).balanceInCents, 12_000);
    const transfer = await call(
        "POST",
        movements,
        { type: "TRANSFER", amountInCents: 2_500, description: "Traspaso", destinationAccountId: f.other },
        201,
    );
    assert.equal(((await call("GET", movements, undefined, 200)) as unknown as { total: number }).total, 2);
    assert.equal((await call("GET", `${movements}/${String(transfer.id)}`, undefined, 200)).id, transfer.id);
    assert.equal((await call("GET", `/accounts/${f.account}`, undefined, 200)).balanceInCents, 9_500);
    assert.equal((await call("GET", `/accounts/${f.other}`, undefined, 200)).balanceInCents, 2_500);
    const extra = await call("POST", movements, { type: "INCOME", amountInCents: 300, description: "Extra" }, 201);
    await call("DELETE", `${movements}/${String(extra.id)}`, undefined, 204);
    assert.equal((await call("GET", `/accounts/${f.account}`, undefined, 200)).balanceInCents, 9_500);
    const cancelled = await call("POST", `/installment-purchases/${f.purchase}/cancel`, {}, 200);
    assert.equal(cancelled.active, false);
    const spare = await call("POST", "/accounts", { name: "Sobrante", type: "CASH" }, 201);
    await call("DELETE", `/accounts/${String(spare.id)}`, undefined, 204);
    assert.ok(seen.every((status) => status < 500));
});

void test("R3, R9: otro usuario recibe el mismo 404 que ante un id inexistente en las 11 rutas y nada cambia", async () => {
    const f = await fixture();
    const stranger = await person();
    const absent = { account: randomUUID(), movement: randomUUID(), purchase: randomUUID() };
    const routes = (ids: { account: string; movement: string; purchase: string }): [string, string, unknown][] => [
        ["GET", `/accounts/${ids.account}`, undefined],
        ["PUT", `/accounts/${ids.account}`, { name: "Robada" }],
        ["DELETE", `/accounts/${ids.account}`, undefined],
        ["GET", `/accounts/${ids.account}/movements`, undefined],
        ["POST", `/accounts/${ids.account}/movements`, { type: "EXPENSE", amountInCents: 5, description: "x" }],
        ["GET", `/accounts/${ids.account}/movements/${ids.movement}`, undefined],
        [
            "PUT",
            `/accounts/${ids.account}/movements/${ids.movement}`,
            {
                type: "INCOME",
                amountInCents: 1,
                accountId: randomUUID(),
                description: "x",
                date: "2026-11-05T10:00:00.000Z",
            },
        ],
        ["DELETE", `/accounts/${ids.account}/movements/${ids.movement}`, undefined],
        ["POST", `/installment-purchases/${ids.purchase}/cancel`, {}],
    ];
    const own = { account: f.account, movement: f.movement, purchase: f.purchase };
    const foreign = routes(own);
    const ghost = routes(absent);
    for (const [index, [method, path, body]] of foreign.entries()) {
        const mine = await api(stranger, method, path, body);
        const none = await api(stranger, method, ghost[index][1], ghost[index][2]);
        assert.equal(mine.status, 404, `${method} ${path}`);
        assert.equal(await mine.text(), await none.text(), `${method} ${path}`);
    }
    assert.deepEqual(await (await api(stranger, "GET", "/accounts")).json(), []);
    const intact = await api(f.owner, "GET", `/accounts/${f.account}`);
    assert.equal((await json(intact)).balanceInCents, 10_000);
    assert.equal((await repos.installmentPurchaseRepository.findById(f.purchase))?.isActive, true);
});

void test("R3, R7: las seis operaciones de /expenses sobre PostgreSQL comparten la serie de folios con /gastos", async () => {
    const owner = await person();
    const home = await json(await api(owner, "POST", "/grupohogares", { name: "Casa" }));
    const group = String(home.id);
    const [category] = (await repos.expenseCategoryRepository.list({ page: 1, limit: 1 })).items;
    const body = (extra: Record<string, unknown> = {}) => ({
        groupId: group,
        categoryId: category.id,
        description: "Compra",
        amountInCents: 100,
        ...extra,
    });
    const first = await api(owner, "POST", "/expenses", body({ split: [{ userId: owner.id, amountInCents: 100 }] }));
    assert.equal(first.status, 201);
    const firstBody = await json(first);
    assert.equal(firstBody.folio, "GAS-000001");
    const second = await api(owner, "POST", "/gastos", body({ split: [{ userId: owner.id, amountInCents: 100 }] }));
    assert.equal((await json(second)).folio, "GAS-000002");
    const third = await api(
        owner,
        "POST",
        "/expenses/split",
        body({ splitType: "equal", participants: [{ userId: owner.id }] }),
    );
    assert.equal((await json(third)).folio, "GAS-000003");

    const list = await json(await api(owner, "GET", `/expenses?grupo=${group}`));
    assert.equal(list.total, 3);
    const one = await json(await api(owner, "GET", `/expenses/${String(firstBody.id)}`));
    assert.equal(one.folio, "GAS-000001");
    const patched = await api(owner, "PATCH", `/expenses/${String(firstBody.id)}`, { description: "Editada" });
    assert.equal(patched.status, 200);
    assert.equal((await json(patched)).folio, "GAS-000001");
    assert.equal((await api(owner, "DELETE", `/expenses/${String(firstBody.id)}`)).status, 204);
    const next = await api(owner, "POST", "/expenses", body({ split: [{ userId: owner.id, amountInCents: 100 }] }));
    assert.equal((await json(next)).folio, "GAS-000004");
});

void test("R3: un token revocado por logout en Redis real da 401 en las cuentas y uno nuevo del mismo usuario sigue vigente", async () => {
    const owner = await person();
    const second = (await tokenService.sign(owner.id)).accessToken;
    revoked.push(tokenIdOf(owner.token), tokenIdOf(second));
    assert.equal((await api(owner, "GET", "/accounts")).status, 200);
    assert.equal((await api(owner, "POST", "/auth/logout", {})).status, 204);
    for (const [method, path] of [
        ["GET", "/accounts"],
        ["POST", "/accounts"],
    ] as const) {
        const response = await api(owner, method, path, method === "POST" ? { name: "x", type: "CASH" } : undefined);
        assert.equal(response.status, 401, `${method} ${path}`);
        assert.equal(response.headers.get("www-authenticate"), "Bearer");
    }
    assert.equal((await api({ id: owner.id, token: second }, "GET", "/accounts")).status, 200);
});

void test("R2 R4: paymentDueDays se guarda, se edita, se borra y sus conflictos responden 400 y 409 sobre PostgreSQL", async () => {
    const owner = await person();
    const created = await api(owner, "POST", "/accounts", {
        name: "Visa",
        type: "CREDIT",
        creditLimitInCents: 100_000,
        cutOffDay: 15,
        paymentDueDays: 20,
    });
    assert.equal(created.status, 201);
    const id = String((await json(created)).id);
    assert.equal((await json(await api(owner, "GET", `/accounts/${id}`))).paymentDueDays, 20);
    const base = { name: "Visa", creditLimitInCents: 100_000, cutOffDay: 15 };
    assert.equal(
        (await json(await api(owner, "PUT", `/accounts/${id}`, { ...base, paymentDueDays: 7 }))).paymentDueDays,
        7,
    );
    assert.equal((await api(owner, "PUT", `/accounts/${id}`, { name: "Visa", cutOffDay: null })).status, 409);
    assert.equal((await api(owner, "PUT", `/accounts/${id}`, { ...base, paymentDueDays: 29 })).status, 400);
    assert.equal(
        (await json(await api(owner, "PUT", `/accounts/${id}`, { ...base, paymentDueDays: null }))).paymentDueDays,
        null,
    );
    const debit = await api(owner, "POST", "/accounts", { name: "D", type: "DEBIT", cutOffDay: 5, paymentDueDays: 5 });
    assert.equal(debit.status, 400);
});
