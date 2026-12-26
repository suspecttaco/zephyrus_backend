import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { DataSource } from "typeorm";
import type { ComputePool } from "../../src/application/compute-pool.js";
import { pairOf } from "../../src/domain/cross-balance-deltas.js";
import { Account } from "../../src/domain/entities/account.js";
import { Budget } from "../../src/domain/entities/budget.js";
import { ExpenseParticipation } from "../../src/domain/entities/expense-participation.js";
import { Expense } from "../../src/domain/entities/expense.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { User } from "../../src/domain/entities/user.js";
import { AccountType, MovementType, UserRole } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { loadCacheConfig } from "../../src/infrastructure/cache/cache-config.js";
import { createCacheLayer } from "../../src/infrastructure/cache/index.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { WorkerPoolComputePool } from "../../src/infrastructure/compute/worker-pool-compute-pool.js";
import { loadRedisConfig } from "../../src/infrastructure/connections/redis-config.js";
import { createRedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { RedisConnection } from "../../src/infrastructure/connections/redis-connection.js";
import type { Singleton } from "../../src/infrastructure/connections/singleton.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import type { AppDependencies } from "../../src/presentation/app.js";
import { fakeClock, testJwtConfig } from "../support/auth-support.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import {
    DEMO_GROUP_ID,
    DEMO_USER_ID,
    FIXTURE_CATEGORY_ID,
    OTHER_USER_ID,
    seedFixtures,
} from "../contracts/fixtures.js";
import type { ContractBackend } from "../contracts/repository-contract.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { cents, factsOf } from "../support/export-oracle.js";
import { csvFacts, readCsv } from "../support/csv-reader.js";
import { readPdfText, readXlsx } from "../support/export-readers.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { testFolio } from "../support/folio.js";

const NOW = new Date("2026-11-24T18:00:00Z");
const MONTH = "mes=2026-11";
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const REDIS_BASE = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";
const REDIS_URL = new URL(REDIS_BASE).pathname.length > 1 ? REDIS_BASE : `${REDIS_BASE.replace(/\/$/, "")}/9`;

type Repos = ContractBackend["repos"];

let dataSource: DataSource;
let redisSkip: string | false = false;
let redis: Singleton<RedisConnection> | undefined;
const known = new Set<string>();

function reachable(url: string): Promise<boolean> {
    const { hostname, port } = new URL(url);
    return new Promise((resolve) => {
        const socket = connect({ host: hostname, port: Number(port || 6379) });
        const finish = (ok: boolean): void => {
            socket.destroy();
            resolve(ok);
        };
        socket.setTimeout(1000, () => {
            finish(false);
        });
        socket.once("connect", () => {
            finish(true);
        });
        socket.once("error", () => {
            finish(false);
        });
    });
}

before(async () => {
    dataSource = await openTestDataSource();
    if (!(await reachable(REDIS_URL))) {
        redisSkip = `Redis is not reachable at TEST_REDIS_URL; start it with "npm run redis:up"`;
        console.warn(`[reports-export.itest] ${redisSkip}`);
        return;
    }
    const config = loadRedisConfig({ REDIS_URL });
    if (!config.enabled) throw new Error("TEST_REDIS_URL must not be empty");
    redis = createRedisConnection(config);
    const deadline = Date.now() + 5000;
    while (redis.get().state() !== "up") {
        if (Date.now() > deadline) throw new Error("redis did not become ready");
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
});

after(async () => {
    if (redis) {
        for (const key of known) await redis.get().eval("return redis.call('DEL', KEYS[1])", 1, key);
        await redis.close();
    }
    await dataSource.destroy();
});

function recording(connection: RedisConnection): Pick<RedisConnection, "eval" | "state"> {
    return {
        state: () => connection.state(),
        eval(script: string, numKeys: number, ...args: (string | number)[]) {
            for (const key of args.slice(0, numKeys)) known.add(String(key));
            return connection.eval(script, numKeys, ...args);
        },
    };
}

async function forgetKnownKeys(): Promise<void> {
    for (const key of known) await redis?.get().eval("return redis.call('DEL', KEYS[1])", 1, key);
    known.clear();
}

async function seedHousehold(repos: Repos): Promise<void> {
    const sep = Expense.create({
        id: randomUUID(),
        groupId: DEMO_GROUP_ID,
        folio: testFolio(),
        paidBy: DEMO_USER_ID,
        categoryId: FIXTURE_CATEGORY_ID,
        description: "gasto",
        amountInCents: 3000,
        date: new Date("2026-09-10T12:00:00Z"),
    });
    const nov = Expense.create({
        id: randomUUID(),
        groupId: DEMO_GROUP_ID,
        folio: testFolio(),
        paidBy: OTHER_USER_ID,
        categoryId: FIXTURE_CATEGORY_ID,
        description: "gasto",
        amountInCents: 1250,
        date: new Date("2026-11-10T12:00:00Z"),
    });
    for (const expense of [sep, nov]) await repos.expenseRepository.save(expense);
    await repos.expenseParticipationRepository.save(
        ExpenseParticipation.create({
            id: randomUUID(),
            expenseId: sep.id,
            userId: OTHER_USER_ID,
            amountInCents: 1000,
        }),
    );
    await repos.expenseParticipationRepository.save(
        ExpenseParticipation.create({ id: randomUUID(), expenseId: nov.id, userId: DEMO_USER_ID, amountInCents: 400 }),
    );
    await repos.budgetRepository.save(
        Budget.create({
            id: randomUUID(),
            groupId: DEMO_GROUP_ID,
            categoryId: FIXTURE_CATEGORY_ID,
            limitAmountInCents: 1000,
            periodStart: new Date("2026-11-01T06:00:00Z"),
            periodEnd: new Date("2026-12-01T06:00:00Z"),
            createdBy: DEMO_USER_ID,
        }),
    );
    await repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [
        pairOf(OTHER_USER_ID, DEMO_USER_ID, Money.fromCents(1000)),
    ]);
}

async function seedPersonalData(repos: Repos): Promise<void> {
    for (const userId of [DEMO_USER_ID, OTHER_USER_ID]) {
        const account = Account.create({
            id: randomUUID(),
            userId,
            name: "Cuenta Secreta Zafiro",
            type: AccountType.DEBIT,
        });
        account.applyMovement(MovementType.INCOME, Money.fromCents(987_654));
        await repos.accountRepository.save(account);
        await repos.movementRepository.save(
            Movement.create({
                id: randomUUID(),
                accountId: account.id,
                destinationAccountId: null,
                type: MovementType.EXPENSE,
                amountInCents: 424_242,
                category: null,
                description: "mov",
                date: new Date("2026-11-10T12:00:00Z"),
            }),
        );
    }
}

interface Api {
    baseURL: string;
    outsiderId: string;
    adminId: string;
    tokens: Map<string, string>;
    download: (format: "excel" | "pdf" | "csv", who?: string, query?: string) => Promise<Download>;
    close: () => Promise<void>;
}

interface Download {
    status: number;
    headers: Headers;
    bytes: Uint8Array;
    json: { error?: { code?: string } };
}

async function serve(repos: Repos, overrides: Partial<AppDependencies> & { computePool: ComputePool }): Promise<Api> {
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: fakeClock().now });
    const outsider = User.create({
        id: randomUUID(),
        email: `ajeno-${randomUUID().slice(0, 8)}@example.test`,
        passwordHash: "opaque-hash",
        name: "Ajeno",
    });
    const admin = User.create({
        id: randomUUID(),
        email: `admin-${randomUUID().slice(0, 8)}@example.test`,
        passwordHash: "opaque-hash",
        name: "Admin global",
        role: UserRole.HOUSEHOLD_ADMIN,
    });
    await repos.userRepository.save(outsider);
    await repos.userRepository.save(admin);
    const app = createApp({
        ...repos,
        ...dormantProjection(repos),
        now: () => NOW,
        requestLogging: false,
        auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
        ...overrides,
    });
    const server: Server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("no address");
    const baseURL = `http://127.0.0.1:${String(address.port)}`;
    const tokens = new Map<string, string>();
    for (const id of [DEMO_USER_ID, OTHER_USER_ID, outsider.id, admin.id])
        tokens.set(id, (await tokenService.sign(id)).accessToken);
    return {
        baseURL,
        outsiderId: outsider.id,
        adminId: admin.id,
        tokens,
        download: async (format, who = DEMO_USER_ID, query = MONTH) => {
            const response = await fetch(
                `${baseURL}/api/v1/reportes/exportar/${format}?grupo=${DEMO_GROUP_ID}${query === "" ? "" : `&${query}`}`,
                { headers: { authorization: `Bearer ${tokens.get(who) ?? ""}` } },
            );
            const bytes = new Uint8Array(await response.arrayBuffer());
            const isJson = (response.headers.get("content-type") ?? "").includes("json");
            return {
                status: response.status,
                headers: response.headers,
                bytes,
                json: isJson ? (JSON.parse(Buffer.from(bytes).toString("utf8")) as Download["json"]) : {},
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

async function memoryRepos(): Promise<Repos> {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return repos;
}

void test("R2/R4: el contenido del archivo con datos de Postgres es el mismo que con memoria, incluida la privacidad", async () => {
    const files: { xlsx: Download; pdf: Download }[] = [];
    for (const backend of [memoryRepos, async () => (await createPostgresBackend(dataSource)).repos]) {
        const repos = await backend();
        await seedHousehold(repos);
        await seedPersonalData(repos);
        const api = await serve(repos, { computePool: new InlineComputePool() });
        try {
            const xlsx = await api.download("excel");
            const pdf = await api.download("pdf");
            assert.equal(xlsx.status, 200);
            assert.equal(pdf.status, 200);
            assert.equal(xlsx.headers.get("content-type"), XLSX_TYPE);
            assert.equal(pdf.headers.get("content-type"), "application/pdf");
            assert.equal(xlsx.headers.get("content-length"), String(xlsx.bytes.length));
            assert.equal(xlsx.headers.get("cache-control"), "no-store");
            const text = `${readPdfText(pdf.bytes).text}\n${JSON.stringify(readXlsx(xlsx.bytes).sheets)}`;
            assert.doesNotMatch(text, /Zafiro|Cuenta Secreta|9876\.54|4242\.42|987654|424242/);
            assert.doesNotMatch(text, /@/);
            files.push({ xlsx, pdf });
        } finally {
            await api.close();
        }
    }
    assert.deepEqual(readXlsx(files[1].xlsx.bytes).sheets, readXlsx(files[0].xlsx.bytes).sheets);
    assert.deepEqual(files[1].pdf.bytes, files[0].pdf.bytes);
    const facts = factsOf(readXlsx(files[1].xlsx.bytes).sheet("Resumen"));
    assert.equal(cents(facts.get("Gasto total")), 1250);
    assert.equal(facts.get("Hogar")?.value, "Casa demo");
});

void test("R3: sobre Postgres 401 sin token, 403 al ajeno exista o no el hogar y 404 solo al administrador global", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const api = await serve(repos, { computePool: new InlineComputePool() });
    try {
        for (const format of ["excel", "pdf"] as const) {
            const anonymous = await fetch(`${api.baseURL}/api/v1/reportes/exportar/${format}?grupo=${DEMO_GROUP_ID}`);
            assert.equal(anonymous.status, 401);
            assert.equal((await api.download(format, api.outsiderId)).status, 403);
            const missing = async (who: string) =>
                (
                    await fetch(`${api.baseURL}/api/v1/reportes/exportar/${format}?grupo=${randomUUID()}&${MONTH}`, {
                        headers: { authorization: `Bearer ${api.tokens.get(who) ?? ""}` },
                    })
                ).status;
            assert.equal(await missing(api.outsiderId), 403);
            assert.equal(await missing(api.adminId), 404);
            assert.equal((await api.download(format, api.adminId)).status, 200);
        }
    } finally {
        await api.close();
    }
});

void test("R9: sobre Postgres el exceso de filas y de bytes responde 422 con JSON", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    await seedHousehold(repos);
    for (const limits of [{ reportExportMaxRows: 2 }, { reportExportMaxBytes: 100 }]) {
        const api = await serve(repos, { computePool: new InlineComputePool(), ...limits });
        try {
            for (const format of ["excel", "pdf"] as const) {
                const reply = await api.download(format);
                assert.equal(reply.status, 422);
                assert.equal(reply.json.error?.code, "unprocessable_entity");
                assert.equal(reply.headers.get("content-disposition"), null);
            }
        } finally {
            await api.close();
        }
    }
});

void test("R9: con un tiempo límite forzado (1 ms) la exportación sobre Postgres responde 504 sin fugas", async () => {
    const pool = new WorkerPoolComputePool({
        driver: "workerpool",
        minWorkers: 0,
        maxWorkers: 1,
        queueMax: 50,
        taskTimeoutMs: 1,
        shutdownTimeoutMs: 1000,
    });
    const { repos } = await createPostgresBackend(dataSource);
    await seedHousehold(repos);
    const api = await serve(repos, { computePool: pool });
    try {
        for (const format of ["excel", "pdf"] as const) {
            const reply = await api.download(format);
            assert.equal(reply.status, 504, format);
            assert.equal(reply.json.error?.code, "gateway_timeout");
            const text = Buffer.from(reply.bytes).toString("utf8");
            assert.doesNotMatch(text, /reports\.|compute|stack|cause/i);
            assert.equal(reply.headers.get("content-disposition"), null);
        }
    } finally {
        await api.close();
        await pool.close();
    }
});

void test("R8: con un pool de hilos real y datos de Postgres se generan ambos archivos", async () => {
    const pool = new WorkerPoolComputePool({
        driver: "workerpool",
        minWorkers: 0,
        maxWorkers: 2,
        queueMax: 10,
        taskTimeoutMs: 30_000,
        shutdownTimeoutMs: 1000,
    });
    const { repos } = await createPostgresBackend(dataSource);
    await seedHousehold(repos);
    const api = await serve(repos, { computePool: pool });
    try {
        const xlsx = await api.download("excel");
        const pdf = await api.download("pdf");
        assert.equal(xlsx.status, 200);
        assert.equal(pdf.status, 200);
        assert.equal(cents(factsOf(readXlsx(xlsx.bytes).sheet("Resumen")).get("Gasto total")), 1250);
        assert.ok(readPdfText(pdf.bytes).lines.includes("$12.50"));
    } finally {
        await api.close();
        await pool.close();
    }
});

async function cachedApi(): Promise<Api & { repos: Repos; layer: ReturnType<typeof createCacheLayer> }> {
    if (!redis) throw new Error("redis connection is not open");
    await forgetKnownKeys();
    const { repos } = await createPostgresBackend(dataSource);
    const layer = createCacheLayer({
        persistence: repos,
        config: loadCacheConfig({}),
        redis: recording(redis.get()),
        warn: () => undefined,
    });
    const api = await serve(repos, {
        expenseRepository: layer.repositories.expenseRepository,
        settlementRepository: layer.repositories.settlementRepository,
        expenseCategoryRepository: layer.repositories.expenseCategoryRepository,
        expenseParticipationRepository: layer.repositories.expenseParticipationRepository,
        budgetRepository: layer.repositories.budgetRepository,
        crossBalanceRepository: layer.repositories.crossBalanceRepository,
        groupMembershipRepository: layer.repositories.groupMembershipRepository,
        reportCache: layer.reportCache,
        unitOfWork: layer.unitOfWork,
        cacheOutcomes: layer.outcomes,
        computePool: new InlineComputePool(),
    });
    return { ...api, repos, layer };
}

async function post(api: Api, path: string, body: unknown): Promise<number> {
    const response = await fetch(`${api.baseURL}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${api.tokens.get(DEMO_USER_ID) ?? ""}`, "content-type": "application/json" },
        body: JSON.stringify(body),
    });
    await response.text();
    return response.status;
}

const total = async (api: Api): Promise<number> =>
    cents(factsOf(readXlsx((await api.download("excel")).bytes).sheet("Resumen")).get("Gasto total"));

void test("Redis real y Postgres: una escritura invalida el siguiente archivo y no se guarda ningún binario", async (t) => {
    if (redisSkip) {
        t.skip(redisSkip);
        return;
    }
    const api = await cachedApi();
    try {
        assert.equal(await total(api), 0);
        assert.equal(await total(api), 0);
        const status = await post(api, "/api/v1/gastos", {
            groupId: DEMO_GROUP_ID,
            categoryId: FIXTURE_CATEGORY_ID,
            description: "Compra",
            amountInCents: 1000,
            date: "2026-11-05T12:00:00Z",
            split: [
                { userId: DEMO_USER_ID, amountInCents: 400 },
                { userId: OTHER_USER_ID, amountInCents: 600 },
            ],
        });
        assert.equal(status, 201);
        assert.equal(await total(api), 1000);
        const owed = factsOf(readXlsx((await api.download("excel")).bytes).sheet("Resumen")).get(
            "Total adeudado entre miembros",
        );
        assert.equal(cents(owed), 600);
        assert.equal((await api.download("pdf")).status, 200);

        const keys = [...known];
        assert.ok(
            keys.some((key) => key.includes(`rep:${DEMO_GROUP_ID}`)),
            keys.join(","),
        );
        for (const key of keys) {
            const raw = String(await redis?.get().eval("return redis.call('GET', KEYS[1])", 1, key));
            assert.ok(!raw.startsWith("PK") && !raw.startsWith("%PDF"), key);
            assert.doesNotMatch(raw, /\[Content_Types\]|%%EOF/);
            assert.doesNotMatch(key, /excel|pdf|xlsx|export/i);
        }
    } finally {
        await api.close();
    }
});

void test("Redis real y Postgres: la invalidación dentro de una transacción ocurre al cerrarla y el archivo siguiente ve lo confirmado", async (t) => {
    if (redisSkip) {
        t.skip(redisSkip);
        return;
    }
    const api = await cachedApi();
    try {
        const limit = async (): Promise<number> =>
            cents(factsOf(readXlsx((await api.download("excel")).bytes).sheet("Resumen")).get("Presupuesto: límite"));
        assert.equal(await limit(), 0);
        assert.equal(await limit(), 0);

        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        let reached!: () => void;
        const midway = new Promise<void>((resolve) => {
            reached = resolve;
        });
        const transaction = api.layer.unitOfWork.run(async () => {
            await api.layer.repositories.budgetRepository.save(
                Budget.create({
                    id: randomUUID(),
                    groupId: DEMO_GROUP_ID,
                    categoryId: FIXTURE_CATEGORY_ID,
                    limitAmountInCents: 700,
                    periodStart: new Date("2026-11-01T06:00:00Z"),
                    periodEnd: new Date("2026-12-01T06:00:00Z"),
                    createdBy: DEMO_USER_ID,
                }),
            );
            reached();
            await gate;
        });
        await midway;
        assert.equal(await limit(), 0);
        release();
        await transaction;
        assert.equal(await limit(), 700);
    } finally {
        await api.close();
    }
});

const csvTotal = async (api: Api): Promise<number> =>
    Math.round(Number(csvFacts(readCsv((await api.download("csv")).bytes)).get("Gasto total")) * 100);

void test("CSV R2/R5/R10: el contenido con datos de Postgres es el mismo que con memoria y no trae datos personales", async () => {
    const files: Download[] = [];
    for (const backend of [memoryRepos, async () => (await createPostgresBackend(dataSource)).repos]) {
        const repos = await backend();
        await seedHousehold(repos);
        await seedPersonalData(repos);
        const api = await serve(repos, { computePool: new InlineComputePool() });
        try {
            const csv = await api.download("csv");
            assert.equal(csv.status, 200);
            assert.equal(csv.headers.get("content-type"), "text/csv; charset=utf-8");
            assert.equal(csv.headers.get("content-length"), String(csv.bytes.length));
            assert.equal(csv.headers.get("cache-control"), "no-store");
            assert.deepEqual([...csv.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
            const text = Buffer.from(csv.bytes).toString("utf8");
            assert.doesNotMatch(text, /Zafiro|Cuenta Secreta|9876\.54|4242\.42/);
            assert.doesNotMatch(text, /@/);
            files.push(csv);
        } finally {
            await api.close();
        }
    }
    assert.deepEqual(readCsv(files[1].bytes), readCsv(files[0].bytes));
    const facts = csvFacts(readCsv(files[1].bytes));
    assert.equal(facts.get("Gasto total"), "12.50");
    assert.equal(facts.get("Hogar"), "Casa demo");
});

void test("CSV R3/R4: sobre Postgres 401 sin token, 403 al ajeno exista o no el hogar y 404 solo al administrador global", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const api = await serve(repos, { computePool: new InlineComputePool() });
    try {
        const anonymous = await fetch(`${api.baseURL}/api/v1/reportes/exportar/csv?grupo=${DEMO_GROUP_ID}`);
        assert.equal(anonymous.status, 401);
        assert.equal((await api.download("csv", api.outsiderId)).status, 403);
        const missing = async (who: string) =>
            (
                await fetch(`${api.baseURL}/api/v1/reportes/exportar/csv?grupo=${randomUUID()}&${MONTH}`, {
                    headers: { authorization: `Bearer ${api.tokens.get(who) ?? ""}` },
                })
            ).status;
        assert.equal(await missing(api.outsiderId), 403);
        assert.equal(await missing(api.adminId), 404);
        assert.equal((await api.download("csv", api.adminId)).status, 200);
    } finally {
        await api.close();
    }
});

void test("CSV R8: sobre Postgres el exceso de filas y de bytes responde 422 con JSON y nunca un CSV parcial", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    await seedHousehold(repos);
    for (const limits of [{ reportExportMaxRows: 2 }, { reportExportMaxBytes: 100 }]) {
        const api = await serve(repos, { computePool: new InlineComputePool(), ...limits });
        try {
            const reply = await api.download("csv");
            assert.equal(reply.status, 422);
            assert.equal(reply.json.error?.code, "unprocessable_entity");
            assert.equal(reply.headers.get("content-disposition"), null);
        } finally {
            await api.close();
        }
    }
});

void test("CSV R8: con un tiempo limite forzado (1 ms) el CSV sobre Postgres responde 504 sin fugas", async () => {
    const pool = new WorkerPoolComputePool({
        driver: "workerpool",
        minWorkers: 0,
        maxWorkers: 1,
        queueMax: 50,
        taskTimeoutMs: 1,
        shutdownTimeoutMs: 1000,
    });
    const { repos } = await createPostgresBackend(dataSource);
    await seedHousehold(repos);
    const api = await serve(repos, { computePool: pool });
    try {
        const reply = await api.download("csv");
        assert.equal(reply.status, 504);
        assert.equal(reply.json.error?.code, "gateway_timeout");
        assert.doesNotMatch(Buffer.from(reply.bytes).toString("utf8"), /reports\.|compute|stack|cause/i);
        assert.equal(reply.headers.get("content-disposition"), null);
    } finally {
        await api.close();
        await pool.close();
    }
});

void test("CSV Redis real y Postgres: una escritura invalida el siguiente CSV y no se guarda el archivo", async (t) => {
    if (redisSkip) {
        t.skip(redisSkip);
        return;
    }
    const api = await cachedApi();
    try {
        assert.equal(await csvTotal(api), 0);
        assert.equal(await csvTotal(api), 0);
        const status = await post(api, "/api/v1/gastos", {
            groupId: DEMO_GROUP_ID,
            categoryId: FIXTURE_CATEGORY_ID,
            description: "Compra",
            amountInCents: 1000,
            date: "2026-11-05T12:00:00Z",
            split: [
                { userId: DEMO_USER_ID, amountInCents: 400 },
                { userId: OTHER_USER_ID, amountInCents: 600 },
            ],
        });
        assert.equal(status, 201);
        assert.equal(await csvTotal(api), 1000);
        for (const key of known) {
            const raw = String(await redis?.get().eval("return redis.call('GET', KEYS[1])", 1, key));
            assert.ok(!raw.startsWith("\uFEFF") && !raw.includes("\r\n"), key);
            assert.doesNotMatch(key, /csv|export/i);
        }
    } finally {
        await api.close();
    }
});
