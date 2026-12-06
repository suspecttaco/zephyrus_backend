import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { passThroughGroupViewCache } from "../src/application/group-view-cache.js";
import { GroupRole } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import { createCacheLayer } from "../src/infrastructure/cache/index.js";
import { loadCacheConfig } from "../src/infrastructure/cache/cache-config.js";
import { balanceCodec, ledgerCodec } from "../src/infrastructure/cache/entity-codecs.js";
import { createMemoryRepositories } from "./helpers.js";
import { buildHarness } from "./support/cache-harness.js";
import { withCachedApp } from "./support/cache-http-support.js";
import type { CachedApp } from "./support/cache-http-support.js";
import { VIEWS, directViews, httpViews, viewPath } from "./support/group-view-support.js";

async function household(app: CachedApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
    const categoryId = await app.firstCategoryId();
    const expense = async (description: string, amountInCents = 1000) => {
        const reply = await app.call("POST", "/api/v1/gastos", ana, {
            groupId: group.id,
            categoryId,
            description,
            amountInCents,
            split: [
                { userId: ana.user.id, amountInCents: amountInCents / 2 },
                { userId: beto.user.id, amountInCents: amountInCents / 2 },
            ],
        });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
    };
    return { ana, beto, group, expense };
}

const viewKeys = (app: CachedApp): string[] => (app.redis?.keys() ?? []).filter((key) => key.includes(":view:"));

void test("R7: la segunda lectura identica de cada vista no llega a los repositorios", async () => {
    await withCachedApp({}, async (app) => {
        const { ana, group, expense } = await household(app);
        await expense("Despensa");
        for (const view of VIEWS) assert.equal((await app.call("GET", viewPath(group.id, view), ana)).status, 200);
        const reads = () => [
            app.crossBalances.calls.findByGroup,
            app.loans.calls.findByGroup,
            app.expenses.calls.listByGroup,
        ];
        const before = reads();
        const first = await httpViews(app, group.id, ana);
        assert.deepEqual(reads(), before);
        assert.deepEqual(first, await directViews(app, group.id));
    });
});

void test("R7: la libreta cacheada rehidrata fechas y el balance rehidrata Money", () => {
    const entries = [
        {
            type: "loan" as const,
            id: "x",
            description: "d",
            amountInCents: 5,
            date: new Date("2026-11-05T10:00:00.000Z"),
            involvedUserIds: ["a", "b"],
            implicitPayerShareInCents: 0,
        },
    ];
    assert.deepEqual(ledgerCodec.decode(ledgerCodec.encode(entries)), entries);
    const debts = [{ debtorId: "a", creditorId: "b", amount: Money.fromCents(250) }];
    const [back] = balanceCodec.decode(balanceCodec.encode(debts));
    assert.equal(back.amount.amountInCents, 250);
    assert.throws(() => balanceCodec.decode("{}"));
    assert.throws(() => ledgerCodec.decode('[{"type":"otro"}]'));
});

void test("R7: todo SET lleva PX mayor que 0 y el TTL de las vistas es el de los listados", async () => {
    await withCachedApp({ redis: true, env: { CACHE_TTL_LIST_SECONDS: "30" } }, async (app) => {
        const { ana, group } = await household(app);
        await httpViews(app, group.id, ana);
        const redis = app.redis;
        assert.ok(redis);
        assert.ok(redis.sets.length > 0);
        assert.ok(redis.sets.every((entry) => entry.px !== undefined && entry.px > 0));
        const keys = viewKeys(app);
        assert.equal(keys.length, VIEWS.length);
        for (const key of keys) assert.equal(redis.pttl(key), 30_000);
        const loads = app.crossBalances.calls.findByGroup;
        redis.advance(31_000);
        await httpViews(app, group.id, ana);
        assert.ok(app.crossBalances.calls.findByGroup > loads);
    });
});

void test("R7: la clave no lleva correo, IP ni id de usuario", async () => {
    await withCachedApp({ redis: true }, async (app) => {
        const { ana, beto, group } = await household(app);
        await httpViews(app, group.id, ana);
        await httpViews(app, group.id, beto);
        const keys = viewKeys(app);
        assert.equal(keys.length, VIEWS.length);
        for (const key of keys) {
            assert.match(key, new RegExp(`^cache:v1:view:rep:${group.id}:`));
            assert.doesNotMatch(key, new RegExp(`@|127\\.0\\.0\\.1|${ana.user.id}|${beto.user.id}`));
        }
    });
});

void test("R8: una entrada corrupta se trata como fallo y se reescribe desde la base", async () => {
    await withCachedApp({ redis: true }, async (app) => {
        const { ana, group, expense } = await household(app);
        await expense("Despensa");
        await httpViews(app, group.id, ana);
        const redis = app.redis;
        assert.ok(redis);
        for (const key of viewKeys(app)) {
            const entry = redis.entries.get(key);
            assert.ok(entry);
            entry.value = "no es json {";
        }
        const errors = app.layer.stats().errors;
        assert.deepEqual(await httpViews(app, group.id, ana), await directViews(app, group.id));
        assert.ok(app.layer.stats().errors > errors);
        const loads = app.crossBalances.calls.findByGroup;
        await httpViews(app, group.id, ana);
        assert.equal(app.crossBalances.calls.findByGroup, loads);
    });
});

void test("R7: una libreta mayor que CACHE_MAX_ENTRY_BYTES no se guarda y la respuesta sale igual", async () => {
    await withCachedApp({ config: { maxEntryBytes: 1024 } }, async (app) => {
        const { ana, group, expense } = await household(app);
        for (let index = 0; index < 12; index += 1) await expense(`Compra ${String(index)} ${"x".repeat(120)}`);
        const first = await app.call("GET", viewPath(group.id, "libreta"), ana);
        assert.equal(first.status, 200);
        assert.equal((first.body.data as unknown[]).length, 12);
        const loads = app.expenses.calls.listByGroup;
        await app.call("GET", viewPath(group.id, "libreta"), ana);
        assert.ok(app.expenses.calls.listByGroup > loads);
    });
});

void test("R7: lecturas concurrentes de una vista fria hacen una sola carga (single-flight)", async () => {
    await withCachedApp({}, async (app) => {
        const { ana, group } = await household(app);
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        let arrived = 0;
        app.crossBalances.intercept(async (method) => {
            if (method !== "findByGroup") return;
            arrived += 1;
            await gate;
        });
        const requests = Array.from({ length: 5 }, () => app.call("GET", viewPath(group.id, "balance"), ana));
        while (arrived === 0) await new Promise<void>((resolve) => setTimeout(resolve, 5));
        release();
        const replies = await Promise.all(requests);
        assert.ok(replies.every((reply) => reply.status === 200));
        assert.equal(app.crossBalances.calls.findByGroup, 1);
    });
});

void test("R8: con Redis que lanza las vistas responden 200 con los datos de la base", async () => {
    await withCachedApp({ redis: true }, async (app) => {
        const { ana, group, expense } = await household(app);
        await expense("Despensa");
        const redis = app.redis;
        assert.ok(redis);
        redis.failure = new Error("redis roto");
        assert.deepEqual(await httpViews(app, group.id, ana), await directViews(app, group.id));
    });
});

void test("R7: con CACHE_ENABLED=false no se envuelve nada", () => {
    const repos = createMemoryRepositories();
    const layer = createCacheLayer({ persistence: repos, config: loadCacheConfig({ CACHE_ENABLED: "false" }) });
    assert.equal(layer.groupViewCache, passThroughGroupViewCache);
    assert.equal(layer.repositories.loanRepository, repos.loanRepository);
    const active = createCacheLayer({ persistence: repos, config: loadCacheConfig({}) });
    assert.notEqual(active.groupViewCache, passThroughGroupViewCache);
    assert.notEqual(active.repositories.loanRepository, repos.loanRepository);
});

void test("R7: compuerta de carrera: una carga que leyo antes de la escritura no deja su valor en la cache", async () => {
    const h = buildHarness({ redis: true });
    const groupId = randomUUID();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    let stored = "viejo";
    const slow = h.layer.groupViewCache.read({ groupId, view: "debts" }, async () => {
        const seen = stored;
        await gate;
        return [seen];
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    stored = "nuevo";
    await h.layer.repositories.crossBalanceRepository.applyDeltas(groupId, []);
    release();
    assert.deepEqual(await slow, ["viejo"]);
    const fresh = await h.layer.groupViewCache.read({ groupId, view: "debts" }, () => Promise.resolve([stored]));
    assert.deepEqual(fresh, ["nuevo"]);
});
