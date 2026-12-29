import { test } from "node:test";
import assert from "node:assert/strict";
import { RETENTION_DAYS, RunDataRetention } from "../src/application/data-retention.js";
import { createLogger } from "../src/application/logging/logger.js";
import { nack } from "../src/application/job-queue.js";
import { STORED_RETENTION_CATEGORIES } from "../src/domain/repositories/data-retention-repository.js";
import type {
    IDataRetentionRepository,
    StoredRetentionCategory,
} from "../src/domain/repositories/data-retention-repository.js";
import { InMemoryJobQueue, InMemoryJobWorker } from "../src/infrastructure/queue/memory-job-queue.js";
import { loadRetentionConfig } from "../src/infrastructure/retention/retention-config.js";
import { createRetentionSweeper } from "../src/infrastructure/retention/sweeper.js";

const NOW = new Date("2027-01-01T00:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function fakeRepository(pending: Partial<Record<StoredRetentionCategory, number>> = {}) {
    const calls: { category: StoredRetentionCategory; before: Date; limit?: number }[] = [];
    const left = { ...pending };
    const repository: IDataRetentionRepository = {
        count: (category, before) => {
            calls.push({ category, before });
            return Promise.resolve(left[category] ?? 0);
        },
        delete: (category, before, limit) => {
            calls.push({ category, before, limit });
            const batch = Math.min(left[category] ?? 0, limit);
            left[category] = (left[category] ?? 0) - batch;
            return Promise.resolve(batch);
        },
        size: () => Promise.resolve({ databaseBytes: 1234, tables: [{ table: "sesiones_refresco", bytes: 99 }] }),
    };
    return { repository, calls, left };
}

function captured() {
    const lines: Record<string, unknown>[] = [];
    const logger = createLogger({
        write: (_level, line) => {
            lines.push(JSON.parse(line) as Record<string, unknown>);
        },
    });
    return { lines, logger };
}

async function queueWithDeadLetters(times: Date[]): Promise<InMemoryJobQueue> {
    let clock = times[0] ?? NOW;
    const queue = new InMemoryJobQueue({
        policy: { maxAttempts: 1, baseMs: 1, maxMs: 1 },
        maxPayloadBytes: 1024,
        now: () => clock,
    });
    const worker = new InMemoryJobWorker(queue, { concurrency: 1, shutdownTimeoutMs: 100 });
    worker.register("bad", () => Promise.resolve(nack("no", { retry: false })));
    await worker.start();
    for (const [index, at] of times.entries()) {
        clock = at;
        await queue.enqueue("bad", {}, { jobId: `d${String(index)}` });
        await worker.drain();
    }
    await worker.stop();
    return queue;
}

void test("N99 R12: cada categoría usa su retención desde el instante de la pasada", async () => {
    const { repository, calls } = fakeRepository();
    await new RunDataRetention(repository, undefined, captured().logger).execute({ now: NOW });

    assert.deepEqual(
        calls.map(({ category, before }) => [category, (NOW.getTime() - before.getTime()) / DAY_MS]),
        [
            ["sessions", 0],
            ["account_tokens", 0],
            ["expense_requests", 30],
            ["household_invitations", 0],
        ],
    );
    assert.equal(RETENTION_DAYS.dead_letters, 30);
});

void test("N99 R15: lotes de 500 y como mucho 20 por categoría y pasada", async () => {
    const { repository, calls, left } = fakeRepository({ sessions: 10_700, account_tokens: 501 });
    const report = await new RunDataRetention(repository, undefined, captured().logger).execute({ now: NOW });

    assert.equal(calls.filter((call) => call.category === "sessions").length, 20);
    assert.ok(calls.every((call) => call.limit === 500));
    assert.equal(report.categories.sessions, 10_000);
    assert.equal(left.sessions, 700);
    assert.equal(report.categories.account_tokens, 501);
});

void test("N99 R15, R16: el fallo de una categoría no detiene las demás y la pasada queda en una línea", async () => {
    const { repository } = fakeRepository({ sessions: 3, account_tokens: 700, expense_requests: 2 });
    let failures = 0;
    const flaky: IDataRetentionRepository = {
        ...repository,
        delete: (category, before, limit) => {
            // Segundo lote: lo ya borrado se sigue contando.
            if (category === "account_tokens" && (failures += 1) === 2) {
                return Promise.reject(new TypeError("boom con datos@privados.test"));
            }
            return repository.delete(category, before, limit);
        },
    };
    const { lines, logger } = captured();
    const report = await new RunDataRetention(flaky, undefined, logger).execute({ now: NOW });

    assert.deepEqual(report.failed, ["account_tokens"]);
    assert.equal(report.categories.account_tokens, 500);
    assert.equal(report.categories.expense_requests, 2);
    assert.deepEqual(
        lines.map((line) => line.event),
        ["data_retention_failed", "data_retention_swept"],
    );
    const [failure, swept] = lines;
    assert.deepEqual([failure.category, failure.error], ["account_tokens", "TypeError"]);
    assert.deepEqual(swept.deleted, report.categories);
    assert.equal(swept.databaseBytes, 1234);
    assert.ok(!JSON.stringify(lines).includes("privados"));
});

void test("N99 R17: el simulacro cuenta, informa tamaños y no borra ni registra una pasada", async () => {
    const { repository, calls, left } = fakeRepository({ sessions: 4 });
    const queue = await queueWithDeadLetters([new Date(NOW.getTime() - 40 * DAY_MS), NOW]);
    const { lines, logger } = captured();
    const report = await new RunDataRetention(repository, queue, logger).execute({ now: NOW, dryRun: true });

    assert.equal(report.categories.sessions, 4);
    assert.equal(report.categories.dead_letters, 1);
    assert.equal(left.sessions, 4);
    assert.ok(calls.every((call) => call.limit === undefined));
    assert.equal((await queue.deadLetters()).length, 2);
    assert.deepEqual(report.tables, [{ table: "sesiones_refresco", bytes: 99 }]);
    assert.deepEqual(lines, []);
});

void test("N99 R12: la cola muerta pierde solo lo que falló hace más de 30 días, por páginas", async () => {
    const cutoff = NOW.getTime() - 30 * DAY_MS;
    const old = Array.from({ length: 120 }, () => new Date(cutoff - 1));
    const queue = await queueWithDeadLetters([...old, new Date(cutoff), NOW]);
    const { repository } = fakeRepository();
    const report = await new RunDataRetention(repository, queue, captured().logger).execute({ now: NOW });

    assert.equal(report.categories.dead_letters, 120);
    assert.deepEqual(
        (await queue.deadLetters()).map((letter) => letter.id),
        ["d120", "d121"],
    );
    assert.equal((await queue.stats()).failed, 2);
});

void test("N99 R15: con la cola caída se anota el fallo y el resto se limpia", async () => {
    const { repository } = fakeRepository({ sessions: 1 });
    const down = () => Promise.reject(new Error("queue down"));
    const queue = { deadLetters: down, discardDeadLetter: down, purgeDeadLetters: down };
    const report = await new RunDataRetention(repository, queue, captured().logger).execute({ now: NOW });

    assert.deepEqual(report.failed, ["dead_letters"]);
    assert.equal(report.categories.sessions, 1);
});

void test("N99 R15: la parada corta entre lotes y no empieza otra categoría", async () => {
    const { repository, calls } = fakeRepository({ sessions: 5_000 });
    const report = await new RunDataRetention(repository, undefined, captured().logger).execute({
        now: NOW,
        shouldStop: () => calls.length >= 2,
    });

    assert.equal(calls.length, 2);
    assert.equal(report.categories.sessions, 1000);
    assert.equal(report.categories.account_tokens, undefined);
    assert.equal(STORED_RETENTION_CATEGORIES.length, 4);
});

void test("N99 R15: el barrido corre al arrancar y vuelve a las 6 horas", async () => {
    const runs: Date[] = [];
    const waits: number[] = [];
    let fire: () => void = () => undefined;
    const sweeper = createRetentionSweeper(
        {
            execute: ({ now }) => {
                runs.push(now);
                return Promise.resolve({
                    dryRun: false,
                    categories: {},
                    failed: [],
                    databaseBytes: null,
                    tables: null,
                });
            },
        },
        () => NOW,
        {
            setTimer: (callback, ms) => {
                fire = callback;
                waits.push(ms);
                return 1;
            },
            clearTimer: () => undefined,
        },
    );

    sweeper.start();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(runs.length, 1);
    assert.deepEqual(waits, [6 * 60 * 60 * 1000]);
    fire();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(runs.length, 2);
    await sweeper.stop();
});

void test("N99 R15: DATA_RETENTION_ENABLED activa por defecto y un valor inválido impide arrancar", () => {
    assert.deepEqual(loadRetentionConfig({}), { enabled: true });
    assert.deepEqual(loadRetentionConfig({ DATA_RETENTION_ENABLED: "false" }), { enabled: false });
    assert.throws(() => loadRetentionConfig({ DATA_RETENTION_ENABLED: "no" }));
});
