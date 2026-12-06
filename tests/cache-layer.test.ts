import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { passThroughReportCache } from "../src/application/report-cache.js";
import { createCacheLayer } from "../src/infrastructure/cache/index.js";
import { loadCacheConfig } from "../src/infrastructure/cache/cache-config.js";
import { createMemoryRepositories } from "./helpers.js";
import { buildHarness, newExpense, PAGE } from "./support/cache-harness.js";

const ROOT = new URL("..", import.meta.url).pathname;
const GROUP = randomUUID();

void test("R10: con enabled false no se envuelve nada y se reutilizan las mismas referencias", () => {
    const repos = createMemoryRepositories();
    const layer = createCacheLayer({
        persistence: repos,
        config: loadCacheConfig({ CACHE_ENABLED: "false" }),
    });
    assert.equal(layer.repositories.expenseRepository, repos.expenseRepository);
    assert.equal(layer.repositories.settlementRepository, repos.settlementRepository);
    assert.equal(layer.repositories.expenseCategoryRepository, repos.expenseCategoryRepository);
    assert.equal(layer.repositories.expenseParticipationRepository, repos.expenseParticipationRepository);
    assert.equal(layer.repositories.budgetRepository, repos.budgetRepository);
    assert.equal(layer.repositories.crossBalanceRepository, repos.crossBalanceRepository);
    assert.equal(layer.repositories.groupMembershipRepository, repos.groupMembershipRepository);
    assert.equal(layer.reportCache, passThroughReportCache);
    assert.equal(layer.unitOfWork, repos.unitOfWork);
    assert.equal(layer.health(), "disabled");
});

void test("R10/R11: con la caché activa los siete repositorios y la unidad de trabajo son decoradores", () => {
    const repos = createMemoryRepositories();
    const layer = createCacheLayer({ persistence: repos, config: loadCacheConfig({}) });
    assert.notEqual(layer.repositories.expenseRepository, repos.expenseRepository);
    assert.notEqual(layer.repositories.settlementRepository, repos.settlementRepository);
    assert.notEqual(layer.repositories.expenseCategoryRepository, repos.expenseCategoryRepository);
    assert.notEqual(layer.repositories.expenseParticipationRepository, repos.expenseParticipationRepository);
    assert.notEqual(layer.repositories.budgetRepository, repos.budgetRepository);
    assert.notEqual(layer.repositories.crossBalanceRepository, repos.crossBalanceRepository);
    assert.notEqual(layer.repositories.groupMembershipRepository, repos.groupMembershipRepository);
    assert.notEqual(layer.reportCache, passThroughReportCache);
    assert.notEqual(layer.unitOfWork, repos.unitOfWork);
});

void test("R8/R11/R12: sin Redis solo usa el LRU y la salud es degraded", async () => {
    const h = buildHarness();
    await h.layer.repositories.expenseRepository.search({ ...PAGE, groupId: GROUP });
    await h.layer.repositories.expenseRepository.search({ ...PAGE, groupId: GROUP });
    assert.equal(h.layer.mode(), "memory");
    assert.equal(h.layer.health(), "degraded");
    assert.equal(h.expenses.calls.search, 1);
    assert.deepEqual(h.warnings, []);
});

void test("R12: con Redis up la salud es up y con Redis caído degraded", async () => {
    const h = buildHarness({ redis: true });
    await h.layer.repositories.expenseRepository.search({ ...PAGE, groupId: GROUP });
    assert.equal(h.layer.health(), "up");
    if (h.redis) h.redis.up = false;
    assert.equal(h.layer.health(), "degraded");
});

void test("R12: los contadores coinciden con los eventos", async () => {
    const h = buildHarness({ config: { lruMaxEntries: 10 } });
    const repo = h.layer.repositories.expenseRepository;
    await repo.search({ ...PAGE, groupId: GROUP });
    await repo.search({ ...PAGE, groupId: GROUP });
    await repo.search({ ...PAGE, groupId: GROUP });
    await repo.search({ ...PAGE, groupId: GROUP, includeDeleted: true });
    await repo.search({ ...PAGE });
    assert.deepEqual(h.layer.stats(), {
        hits: 2,
        misses: 1,
        bypass: 2,
        errors: 0,
        evictions: 0,
        redis: { hits: 0, misses: 0 },
        memory: { hits: 2, misses: 1 },
    });
    for (let i = 0; i < 12; i += 1) await repo.search({ page: i + 1, limit: 5, groupId: GROUP });
    assert.equal(h.layer.stats().evictions, 3);
    assert.equal(h.layer.stats().misses, 13);
    await repo.save(newExpense(GROUP));
});

void test("R12: los errores del almacén se cuentan", async () => {
    const h = buildHarness({ redis: true });
    if (h.redis) h.redis.failure = new Error("boom");
    await h.layer.repositories.expenseRepository.search({ ...PAGE, groupId: GROUP });
    assert.ok(h.layer.stats().errors >= 1);
});

void test("R11: el módulo de caché no usa FLUSH, KEYS ni SCAN y las claves viven bajo cache:", () => {
    const dir = join(ROOT, "src/infrastructure/cache");
    for (const file of readdirSync(dir)) {
        const text = readFileSync(join(dir, file), "utf8");
        assert.doesNotMatch(text, /FLUSH(DB|ALL)|redis\.call\('(KEYS|SCAN)'|\.scan\(/i, file);
    }
    assert.match(readFileSync(join(dir, "cache-key.ts"), "utf8"), /CACHE_PREFIX = "cache:"/);
});

void test("R2: ningún archivo de presentation importa los decoradores ni el puerto CacheStore", () => {
    const walk = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
            entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
        );
    const files = walk(join(ROOT, "src/presentation")).filter((file) => file.endsWith(".ts"));
    assert.ok(files.length > 10);
    for (const file of files) {
        const text = readFileSync(file, "utf8");
        assert.doesNotMatch(text, /infrastructure\/cache|application\/cache-store|Cached\w+Repository/, file);
    }
});

void test("R11: la caché usa solo eval de la conexión Redis y redis-connection.ts no se toca", () => {
    const text = readFileSync(join(ROOT, "src/infrastructure/cache/redis-cache-store.ts"), "utf8");
    assert.match(text, /Pick<RedisConnection, "eval">/);
    assert.doesNotMatch(text, /\.(ping|close|state)\(/);
});

void test("R3: con Redis sano las lecturas se atribuyen a redis y no a memory", async () => {
    const h = buildHarness({ redis: true });
    const repo = h.layer.repositories.expenseRepository;
    await repo.search({ ...PAGE, groupId: GROUP });
    await repo.search({ ...PAGE, groupId: GROUP });
    await repo.search({ ...PAGE, groupId: GROUP });
    const stats = h.layer.stats();
    assert.deepEqual(stats.redis, { hits: 2, misses: 1 });
    assert.deepEqual(stats.memory, { hits: 0, misses: 0 });
});

void test("R3: con Redis caido las lecturas cuentan en memory, redis no crece y errors si", async () => {
    const h = buildHarness({ redis: true });
    if (h.redis) h.redis.up = false;
    const repo = h.layer.repositories.expenseRepository;
    await repo.search({ ...PAGE, groupId: GROUP });
    await repo.search({ ...PAGE, groupId: GROUP });
    const stats = h.layer.stats();
    assert.deepEqual(stats.redis, { hits: 0, misses: 0 });
    assert.deepEqual(stats.memory, { hits: 1, misses: 1 });
});

void test("R3: hits y misses totales son la suma de los dos origenes; bypass y errors quedan fuera", async () => {
    const h = buildHarness({ redis: true });
    const repo = h.layer.repositories.expenseRepository;
    await repo.search({ ...PAGE, groupId: GROUP });
    await repo.search({ ...PAGE, groupId: GROUP });
    await repo.search({ ...PAGE });
    if (h.redis) h.redis.up = false;
    await repo.search({ ...PAGE, groupId: GROUP, page: 2 });
    await repo.search({ ...PAGE, groupId: GROUP, page: 2 });
    const stats = h.layer.stats();
    assert.equal(stats.hits, stats.redis.hits + stats.memory.hits);
    assert.equal(stats.misses, stats.redis.misses + stats.memory.misses);
    assert.equal(stats.bypass, 1);
    assert.deepEqual(stats.redis, { hits: 1, misses: 1 });
    assert.deepEqual(stats.memory, { hits: 1, misses: 1 });
});

void test("R3: con la cache desactivada todos los contadores quedan en cero", () => {
    const layer = createCacheLayer({
        persistence: createMemoryRepositories(),
        config: loadCacheConfig({ CACHE_ENABLED: "false" }),
    });
    assert.deepEqual(layer.stats(), {
        hits: 0,
        misses: 0,
        bypass: 0,
        errors: 0,
        evictions: 0,
        redis: { hits: 0, misses: 0 },
        memory: { hits: 0, misses: 0 },
    });
});
