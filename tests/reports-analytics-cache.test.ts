import { test } from "node:test";
import assert from "node:assert/strict";
import type { ReportCache } from "../src/application/report-cache.js";
import { GroupRole } from "../src/domain/enums.js";
import { DEMO_GROUP_ID } from "./contracts/fixtures.js";
import type { Actor, Body } from "./support/entities-support.js";
import { addExpense } from "./support/report-facts.js";
import { withCachedApp } from "./support/cache-http-support.js";
import type { CachedApp } from "./support/cache-http-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import type { ReportsHttpWorld } from "./support/reports-http.js";
import { reportsWorld } from "./support/reports-world.js";
import { joinByInvitation } from "./support/invitations.js";

const OPTIONS = { redis: true, withOutcomes: true } as const;

const read = (w: ReportsHttpWorld, who: Actor, query?: string, groupId?: string) =>
    w.get("analitica", who, query, groupId);
const xcache = async (w: ReportsHttpWorld, who: Actor, query?: string, groupId?: string) =>
    (await read(w, who, query, groupId)).headers.get("x-cache");

async function warm(w: ReportsHttpWorld, who: Actor): Promise<void> {
    await xcache(w, who);
    assert.equal(await xcache(w, who), "HIT");
}

const data = async (w: ReportsHttpWorld, who: Actor): Promise<Body> => (await read(w, who)).body.data as Body;
const total = async (w: ReportsHttpWorld, who: Actor): Promise<unknown> =>
    ((await data(w, who)).summary as Body).totalInCents;

function expenseBody(w: ReportsHttpWorld, payer: Actor, cents: number, split?: [Actor, number][]): Body {
    return {
        groupId: w.group.id,
        categoryId: w.categoryId,
        description: "Compra",
        amountInCents: cents,
        date: "2026-11-05T12:00:00Z",
        split: (split ?? [[payer, cents]]).map(([who, amountInCents]) => ({ userId: who.user.id, amountInCents })),
    };
}

void test("R11: la segunda lectura identica es HIT, otra ventana es MISS y otro miembro comparte la entrada", () =>
    withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        assert.equal(await xcache(w, w.ana), "MISS");
        assert.equal(await xcache(w, w.ana), "HIT");
        assert.equal(await xcache(w, w.beto), "HIT");
        assert.equal(await xcache(w, w.ana, "mes=10"), "MISS");
        assert.equal(await xcache(w, w.ana), "HIT");
    }));

void test("R11: crear, editar y borrar un gasto invalida la analitica y la lectura siguiente refleja el cambio", () =>
    withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        await warm(w, w.ana);
        const created = await app.call("POST", "/api/v1/gastos", w.ana, expenseBody(w, w.ana, 1000));
        assert.equal(created.status, 201);
        const id = String(created.body.id);
        const afterCreate = await read(w, w.ana);
        assert.equal(afterCreate.headers.get("x-cache"), "MISS");
        assert.equal(((afterCreate.body.data as Body).summary as Body).totalInCents, 1000);

        await warm(w, w.ana);
        const edited = await app.call("PATCH", `/api/v1/gastos/${id}`, w.ana, {
            amountInCents: 1500,
            split: [{ userId: w.ana.user.id, amountInCents: 1500 }],
        });
        assert.equal(edited.status, 200);
        assert.equal(await xcache(w, w.ana), "MISS");
        assert.equal(await total(w, w.ana), 1500);

        await warm(w, w.ana);
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${id}`, w.ana)).status, 204);
        assert.equal(await xcache(w, w.ana), "MISS");
        assert.equal(await total(w, w.ana), 0);
    }));

void test("R11: crear, editar y borrar una participacion invalida el debido por miembro", () =>
    withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        const created = await app.call(
            "POST",
            "/api/v1/gastos",
            w.ana,
            expenseBody(w, w.ana, 1000, [
                [w.ana, 700],
                [w.beto, 300],
            ]),
        );
        const expenseId = String(created.body.id);
        const owedByBeto = async (): Promise<unknown> =>
            ((await data(w, w.ana)).members as Body[]).find((member) => member.userId === w.beto.user.id)?.owedInCents;
        assert.equal(await owedByBeto(), 300);
        await warm(w, w.ana);
        const [share] = (await app.repos.expenseParticipationRepository.findByExpense(expenseId)).filter(
            (item) => item.userId === w.beto.user.id,
        );
        assert.equal(
            (await app.call("PATCH", `/api/v1/participaciongastos/${share.id}`, w.ana, { amountInCents: 200 })).status,
            200,
        );
        assert.equal(await xcache(w, w.ana), "MISS");
        assert.equal(await owedByBeto(), 200);
        await warm(w, w.ana);
        assert.equal((await app.call("DELETE", `/api/v1/participaciongastos/${share.id}`, w.ana)).status, 204);
        assert.equal(await xcache(w, w.ana), "MISS");
        assert.equal(await owedByBeto(), 0);
        await warm(w, w.ana);
        const added = await app.call("POST", "/api/v1/participaciongastos", w.ana, {
            expenseId,
            userId: w.beto.user.id,
            amountInCents: 150,
        });
        assert.equal(added.status, 201);
        assert.equal(await xcache(w, w.ana), "MISS");
        assert.equal(await owedByBeto(), 150);
    }));

void test("R11: una liquidacion que cambia saldos_cruzados invalida las deudas del grafo", () =>
    withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        const created = await app.call(
            "POST",
            "/api/v1/gastos",
            w.ana,
            expenseBody(w, w.ana, 1000, [
                [w.ana, 400],
                [w.beto, 600],
            ]),
        );
        assert.equal(created.status, 201);
        const edges = async (): Promise<unknown> => ((await data(w, w.ana)).debts as Body).edges;
        assert.deepEqual(await edges(), [{ debtorId: w.beto.user.id, creditorId: w.ana.user.id, amountInCents: 600 }]);
        await warm(w, w.ana);
        const settled = await app.call("POST", "/api/v1/liquidaciones/saldar", w.beto, {
            groupId: w.group.id,
            fromUserId: w.beto.user.id,
            toUserId: w.ana.user.id,
            amountInCents: 250,
        });
        assert.equal(settled.status, 201);
        assert.equal(await xcache(w, w.ana), "MISS");
        assert.deepEqual(await edges(), [{ debtorId: w.beto.user.id, creditorId: w.ana.user.id, amountInCents: 350 }]);
    }));

void test("R11: alta y baja de un miembro invalidan la analitica", () =>
    withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        const newcomer = await app.actor();
        const count = async (): Promise<number> => ((await data(w, w.ana)).members as Body[]).length;
        assert.equal(await count(), 3);
        await warm(w, w.ana);
        await joinByInvitation(
            (path, body) => app.call("POST", path, w.ana, body),
            (path, body) => app.call("POST", path, newcomer, body),
            w.group.id,
        );
        assert.equal(await xcache(w, w.ana), "MISS");
        assert.equal(await count(), 4);
        await warm(w, w.ana);
        const removed = await app.call(
            "DELETE",
            `/api/v1/grupohogares/${w.group.id}/miembros/${newcomer.user.id}`,
            w.ana,
        );
        assert.equal(removed.status, 204);
        assert.equal(await xcache(w, w.ana), "MISS");
        assert.equal(await count(), 3);
    }));

void test("R11: escribir en un hogar no invalida la analitica de otro", () =>
    withCachedApp(OPTIONS, async (app: CachedApp) => {
        const w = await reportsHttpWorld(app);
        const other = await app.seedGroup(w.ajeno.user, [[w.beto.user, GroupRole.MEMBER]]);
        assert.equal(await xcache(w, w.beto, undefined, other.id), "MISS");
        assert.equal(await xcache(w, w.beto, undefined, other.id), "HIT");
        await app.call("POST", "/api/v1/gastos", w.ana, expenseBody(w, w.ana, 700));
        assert.equal(await xcache(w, w.beto, undefined, other.id), "HIT");
        assert.equal(await xcache(w, w.ana), "MISS");
    }));

void test("R11: con la cache deshabilitada o caida la analitica se calcula sin error", async () => {
    await withCachedApp({ withOutcomes: true, config: { enabled: false } }, async (app) => {
        const w = await reportsHttpWorld(app);
        await w.spend({ amountInCents: 900 });
        const reply = await read(w, w.ana);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("x-cache"), null);
        assert.equal(await total(w, w.ana), 900);
    });
    await withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        await w.spend({ amountInCents: 900 });
        await warm(w, w.ana);
        if (!app.redis) throw new Error("redis double expected");
        app.redis.failure = new Error("redis exploded");
        assert.equal((await read(w, w.ana)).status, 200);
        assert.equal(await total(w, w.ana), 900);
    });
});

void test("R9/R11: el payload cacheado no contiene datos personales", () =>
    withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        const secret = await w.account(w.beto, { name: "Cuenta personal secreta", balanceInCents: 424_242 });
        await w.spend({ amountInCents: 100, shares: [[w.beto, 100]] });
        await warm(w, w.beto);
        const stored = app.redis ? [...app.redis.entries.values()].map((entry) => entry.value).join("\n") : "";
        assert.ok(stored.length > 0);
        for (const forbidden of ["Cuenta personal secreta", "424242", secret.id, "assetsInCents", "netWorthInCents"]) {
            assert.ok(!stored.includes(forbidden), forbidden);
        }
    }));

void test("R11: complete se evalua al calcular y se conserva en la cache hasta que expira la entrada", async () => {
    let now = new Date("2026-11-24T18:00:00Z");
    const entries = new Map<string, unknown>();
    const reportCache: ReportCache = {
        read: async <T>(
            input: { groupId: string; report: string; period: { from: Date; to: Date } },
            load: () => Promise<T>,
        ) => {
            const key = `${input.groupId}|${input.report}|${input.period.from.toISOString()}|${input.period.to.toISOString()}`;
            if (!entries.has(key)) entries.set(key, JSON.parse(JSON.stringify(await load())));
            return entries.get(key) as T;
        },
    };
    const w = await reportsWorld({ reportCache, now: () => now });
    await addExpense(w.repos, { amountInCents: 100, date: new Date("2026-11-10T12:00:00Z") });
    const period = { from: new Date("2026-11-01T06:00:00Z"), to: new Date("2026-12-01T06:00:00Z") };
    const complete = async (): Promise<boolean> =>
        (await w.analytics.execute({ context: w.people.member, groupId: DEMO_GROUP_ID, period })).series[0].complete;
    assert.equal(await complete(), false);
    now = new Date("2026-12-02T12:00:00Z");
    assert.equal(await complete(), false);
    entries.clear();
    assert.equal(await complete(), true);
});
