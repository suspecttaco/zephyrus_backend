import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Redis } from "ioredis";
import { buildOpenApiDocument } from "../../src/presentation/openapi/openapi.js";
import { connectTestDataSource, resolveTestDatabase } from "../integration/postgres-test-support.js";
import { liveRequest } from "./live-api.js";
import type { LiveReply } from "./live-api.js";
import { createContractValidator } from "./openapi-contract.js";
import { SEED_TEST_PASSWORD } from "./hasher-support.js";
import { runCli, spawnTs } from "./process-helpers.js";
import type { RunResult } from "./process-helpers.js";

const JWT_SECRET = "e2e-flow-jwt-secret-0123456789-abcdefghijkl";
export const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";

function databaseEnv(): Record<string, string> {
    return { DATABASE_URL: resolveTestDatabase().url, DATABASE_CONNECT_TIMEOUT_MS: "3000" };
}

function expectOk(result: RunResult): void {
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
}

// Esquema vacío -> migraciones -> seed: el flujo parte siempre de la misma base *_test, sin depender de otras pruebas.
export async function prepareDatabase(): Promise<void> {
    const dataSource = await connectTestDataSource({ dropSchema: true });
    try {
        await dataSource.query("DROP SCHEMA public CASCADE");
        await dataSource.query("CREATE SCHEMA public");
    } finally {
        await dataSource.destroy();
    }
    expectOk(await runCli(["migrate"], databaseEnv()));
    expectOk(await runCli(["seed"], { ...databaseEnv(), SEED_DEMO_PASSWORD: SEED_TEST_PASSWORD }));
}

export interface RealServer {
    output: () => string;
    waitForOutput: (pattern: RegExp) => Promise<RegExpExecArray>;
    base: string;
    queuePrefix: string;
    stop(): Promise<RunResult>;
}

export async function startRealServer(extraEnv: Record<string, string> = {}): Promise<RealServer> {
    const queuePrefix = `e2e-${randomBytes(4).toString("hex")}`;
    const server = spawnTs("src/server.ts", [], {
        ...databaseEnv(),
        JWT_SECRET,
        PERSISTENCE_DRIVER: "postgres",
        DATABASE_POOL_MAX: "5",
        REDIS_URL,
        QUEUE_PREFIX: queuePrefix,
        COMPUTE_DRIVER: "workerpool",
        PORT: "0",
        ...extraEnv,
    });
    const [, port] = await server.waitForOutput(/"event":"server_started".*"port":(\d+)/);
    return {
        base: `http://127.0.0.1:${port}`,
        queuePrefix,
        output: server.output,
        waitForOutput: server.waitForOutput,
        stop: () => {
            server.child.kill("SIGTERM");
            return server.exited;
        },
    };
}

// Mismo entorno que el servidor, como los contenedores app y worker: comparten base, cola y JWT_SECRET.
export function spawnWorker(queuePrefix: string, extraEnv: Record<string, string> = {}) {
    return spawnTs("src/worker.ts", [], {
        ...databaseEnv(),
        JWT_SECRET,
        PERSISTENCE_DRIVER: "postgres",
        DATABASE_POOL_MAX: "5",
        REDIS_URL,
        QUEUE_PREFIX: queuePrefix,
        ...extraEnv,
    });
}

export async function dropQueueKeys(prefix: string): Promise<void> {
    const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });
    try {
        const keys = await redis.keys(`${prefix}:*`);
        if (keys.length > 0) await redis.del(...keys);
    } finally {
        redis.disconnect();
    }
}

// Un trabajo completado puede no conservarse: la prueba de que ya pasó queda en el flujo de eventos de la cola.
export async function untilJobCompleted(prefix: string, jobId: string, label: string): Promise<void> {
    const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });
    try {
        await until(async () => {
            const events = await redis.xrange(`${prefix}:jobs:events`, "-", "+");
            return events.some(([, fields]) => fields.includes("completed") && fields.includes(jobId)) || undefined;
        }, label);
    } finally {
        redis.disconnect();
    }
}

const doc = buildOpenApiDocument();
const validator = createContractValidator(doc);

// Cada respuesta del flujo se valida contra el contrato OpenAPI antes de afirmar sus cifras.
export async function contracted(
    base: string,
    method: string,
    path: string,
    token?: string,
    body?: unknown,
    headers?: Record<string, string>,
): Promise<LiveReply> {
    const reply = await liveRequest(base, method, path, token, body, headers);
    const isJson = (reply.headers.get("content-type") ?? "").includes("json");
    validator.validate({
        method,
        path,
        status: reply.status,
        headers: reply.headers,
        body: isJson ? reply.body : reply.raw.length === 0 ? "" : reply.raw,
    });
    return reply;
}

export interface OracleExpense {
    paidBy: string;
    shares: Record<string, number>;
}

export interface OraclePayment {
    from: string;
    to: string;
    amountInCents: number;
}

// Oráculo independiente del servidor: la deuda neta de `from` hacia `to` sale solo de los gastos y pagos, en enteros.
export function netDebt(from: string, to: string, expenses: OracleExpense[], payments: OraclePayment[]): number {
    let owed = 0;
    for (const expense of expenses) {
        if (expense.paidBy === to) owed += expense.shares[from] ?? 0;
        if (expense.paidBy === from) owed -= expense.shares[to] ?? 0;
    }
    for (const payment of payments) {
        if (payment.from === from && payment.to === to) owed -= payment.amountInCents;
        if (payment.from === to && payment.to === from) owed += payment.amountInCents;
    }
    return owed;
}

export function totalSpent(expenses: OracleExpense[]): number {
    return expenses.reduce((sum, expense) => sum + Object.values(expense.shares).reduce((a, b) => a + b, 0), 0);
}

export function spentBy(expenses: OracleExpense[], payer: string): number {
    return totalSpent(expenses.filter((expense) => expense.paidBy === payer));
}

export async function until<T>(attempt: () => Promise<T | undefined>, label: string, timeoutMs = 15_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await attempt();
        if (value !== undefined) return value;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}
