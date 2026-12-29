import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Movement } from "../src/domain/entities/movement.js";
import { AccountType, GroupRole, MovementType } from "../src/domain/enums.js";
import type { Actor, Body } from "./support/entities-support.js";
import { withCachedApp } from "./support/cache-http-support.js";
import type { CachedApp } from "./support/cache-http-support.js";
import { reportsHttpWorld, REPORT_PATHS, MES } from "./support/reports-http.js";
import type { ReportsHttpWorld } from "./support/reports-http.js";
import { joinByInvitation } from "./support/invitations.js";

const OPTIONS = { redis: true, withOutcomes: true } as const;

async function setup(app: CachedApp) {
    return reportsHttpWorld(app);
}

const xcache = async (w: ReportsHttpWorld, report: string, who: Actor, groupId?: string) =>
    (await w.get(report, who, undefined, groupId)).headers.get("x-cache");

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

async function warm(w: ReportsHttpWorld, report: string, who: Actor): Promise<void> {
    await xcache(w, report, who);
    assert.equal(await xcache(w, report, who), "HIT");
}

void test("R10: la segunda lectura identica de cada reporte es HIT", async () => {
    await withCachedApp(OPTIONS, async (app) => {
        const w = await setup(app);
        for (const report of REPORT_PATHS) assert.equal(await xcache(w, report, w.ana), "MISS");
        for (const report of REPORT_PATHS) assert.equal(await xcache(w, report, w.ana), "HIT");
        for (const report of REPORT_PATHS) assert.equal(await xcache(w, report, w.beto), "HIT");
    });
});

void test("R10: periodos distintos tienen claves distintas", async () => {
    await withCachedApp(OPTIONS, async (app) => {
        const w = await setup(app);
        assert.equal((await w.get("balance", w.ana, `mes=${MES}`)).headers.get("x-cache"), "MISS");
        assert.equal((await w.get("balance", w.ana, "mes=10")).headers.get("x-cache"), "MISS");
        assert.equal((await w.get("balance", w.ana, `mes=${MES}`)).headers.get("x-cache"), "HIT");
    });
});

void test("R10: crear, editar y borrar un gasto invalida los reportes y la lectura siguiente refleja el cambio", async () => {
    await withCachedApp(OPTIONS, async (app) => {
        const w = await setup(app);
        for (const report of REPORT_PATHS) await warm(w, report, w.ana);

        const created = await app.call("POST", "/api/v1/gastos", w.ana, expenseBody(w, w.ana, 1000));
        assert.equal(created.status, 201);
        const id = String(created.body.id);
        const afterCreate = await w.get("distribucion-gastos", w.ana);
        assert.equal(afterCreate.headers.get("x-cache"), "MISS");
        assert.equal((afterCreate.body.data as Body & { household: Body }).household.totalInCents, 1000);
        assert.equal(await xcache(w, "balance", w.ana), "MISS");
        assert.equal(await xcache(w, "gasto-vs-presupuesto", w.ana), "MISS");

        await warm(w, "distribucion-gastos", w.ana);
        const edited = await app.call("PATCH", `/api/v1/gastos/${id}`, w.ana, {
            amountInCents: 1500,
            split: [{ userId: w.ana.user.id, amountInCents: 1500 }],
        });
        assert.equal(edited.status, 200);
        const afterEdit = await w.get("distribucion-gastos", w.ana);
        assert.equal(afterEdit.headers.get("x-cache"), "MISS");
        assert.equal((afterEdit.body.data as Body & { household: Body }).household.totalInCents, 1500);

        await warm(w, "balance", w.ana);
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${id}`, w.ana)).status, 204);
        const afterDelete = await w.get("balance", w.ana);
        assert.equal(afterDelete.headers.get("x-cache"), "MISS");
        assert.equal(((afterDelete.body.data as Body).period as Body).expensesInCents, 0);
    });
});

void test("R10: crear, editar y borrar una participacion invalida el reparto por persona", async () => {
    await withCachedApp(OPTIONS, async (app) => {
        const w = await setup(app);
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
        const people = async (): Promise<Body[]> => {
            const reply = await w.get("distribucion-gastos", w.ana);
            return ((reply.body.data as Body).household as Body).byPerson as Body[];
        };
        const owedByBeto = async (): Promise<unknown> =>
            (await people()).find((person) => person.userId === w.beto.user.id)?.owedInCents;
        assert.equal(await owedByBeto(), 300);
        await warm(w, "distribucion-gastos", w.ana);

        const [betoShare] = (await app.repos.expenseParticipationRepository.findByExpense(expenseId)).filter(
            (share) => share.userId === w.beto.user.id,
        );
        const updated = await app.call("PATCH", `/api/v1/participaciongastos/${betoShare.id}`, w.ana, {
            amountInCents: 200,
        });
        assert.equal(updated.status, 200, JSON.stringify(updated.body));
        assert.equal(await xcache(w, "distribucion-gastos", w.ana), "MISS");
        assert.equal(await owedByBeto(), 200);

        await warm(w, "distribucion-gastos", w.ana);
        assert.equal((await app.call("DELETE", `/api/v1/participaciongastos/${betoShare.id}`, w.ana)).status, 204);
        assert.equal(await xcache(w, "distribucion-gastos", w.ana), "MISS");
        assert.equal(await owedByBeto(), undefined);

        await warm(w, "distribucion-gastos", w.ana);
        const added = await app.call("POST", "/api/v1/participaciongastos", w.ana, {
            expenseId,
            userId: w.beto.user.id,
            amountInCents: 150,
        });
        assert.equal(added.status, 201, JSON.stringify(added.body));
        assert.equal(await xcache(w, "distribucion-gastos", w.ana), "MISS");
        assert.equal(await owedByBeto(), 150);
    });
});

void test("R10: crear un presupuesto invalida la comparativa de presupuestos", async () => {
    await withCachedApp(OPTIONS, async (app) => {
        const w = await setup(app);
        await w.spend({ amountInCents: 400 });
        await warm(w, "gasto-vs-presupuesto", w.ana);
        const created = await app.call("POST", "/api/v1/presupuestos", w.ana, {
            groupId: w.group.id,
            categoryId: w.categoryId,
            limitAmountInCents: 1000,
            periodStart: "2026-11-01T06:00:00.000Z",
            periodEnd: "2026-12-01T06:00:00.000Z",
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const reply = await w.get("gasto-vs-presupuesto", w.ana);
        assert.equal(reply.headers.get("x-cache"), "MISS");
        assert.equal(((reply.body.data as Body).rows as Body[]).length, 1);
    });
});

void test("R10: una liquidacion que cambia saldos_cruzados invalida el balance", async () => {
    await withCachedApp(OPTIONS, async (app) => {
        const w = await setup(app);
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
        const nets = async (): Promise<number[]> => {
            const reply = await w.get("balance", w.ana);
            return (((reply.body.data as Body).household as Body).members as Body[]).map(
                (member) => member.netInCents as number,
            );
        };
        assert.deepEqual(await nets(), [600, 0, -600]);
        await warm(w, "balance", w.ana);
        const settled = await app.call("POST", "/api/v1/liquidaciones/saldar", w.beto, {
            groupId: w.group.id,
            fromUserId: w.beto.user.id,
            toUserId: w.ana.user.id,
            amountInCents: 250,
        });
        assert.equal(settled.status, 201, JSON.stringify(settled.body));
        assert.equal(await xcache(w, "balance", w.ana), "MISS");
        assert.deepEqual(await nets(), [350, 0, -350]);
    });
});

void test("R10: alta y baja de un miembro invalidan el balance", async () => {
    await withCachedApp(OPTIONS, async (app) => {
        const w = await setup(app);
        const newcomer = await app.actor();
        const count = async (): Promise<number> => {
            const reply = await w.get("balance", w.ana);
            return (((reply.body.data as Body).household as Body).members as Body[]).length;
        };
        assert.equal(await count(), 3);
        await warm(w, "balance", w.ana);
        await joinByInvitation(
            (path, body) => app.call("POST", path, w.ana, body),
            (path, body) => app.call("POST", path, newcomer, body),
            w.group.id,
        );
        assert.equal(await xcache(w, "balance", w.ana), "MISS");
        assert.equal(await count(), 4);
        await warm(w, "balance", w.ana);
        const removed = await app.call(
            "DELETE",
            `/api/v1/grupohogares/${w.group.id}/miembros/${newcomer.user.id}`,
            w.ana,
        );
        assert.equal(removed.status, 204, JSON.stringify(removed.body));
        assert.equal(await xcache(w, "balance", w.ana), "MISS");
        assert.equal(await count(), 3);
    });
});

void test("R10: escribir en un hogar no invalida la cache de otro", async () => {
    await withCachedApp(OPTIONS, async (app) => {
        const w = await setup(app);
        const other = await app.seedGroup(w.ajeno.user, [[w.beto.user, GroupRole.MEMBER]]);
        assert.equal(await xcache(w, "balance", w.beto, other.id), "MISS");
        assert.equal(await xcache(w, "balance", w.beto, other.id), "HIT");
        await app.call("POST", "/api/v1/gastos", w.ana, expenseBody(w, w.ana, 700));
        assert.equal(await xcache(w, "balance", w.beto, other.id), "HIT");
        assert.equal(await xcache(w, "balance", w.ana), "MISS");
    });
});

void test("R10: una transaccion que revierte no deja el valor previo cacheado como vigente", async () => {
    await withCachedApp(OPTIONS, async (app) => {
        const w = await setup(app);
        await warm(w, "balance", w.ana);
        const rejected = await app.call("POST", "/api/v1/gastos", w.ana, {
            ...expenseBody(w, w.ana, 1000),
            split: [{ userId: w.ana.user.id, amountInCents: 1 }],
        });
        assert.ok(rejected.status >= 400 && rejected.status < 500);
        const reply = await w.get("balance", w.ana);
        assert.equal(((reply.body.data as Body).period as Body).expensesInCents, 0);
    });
});

void test("R10: con la cache deshabilitada o caida los reportes se calculan sin error", async () => {
    await withCachedApp({ withOutcomes: true, config: { enabled: false } }, async (app) => {
        const w = await setup(app);
        await w.spend({ amountInCents: 900 });
        for (const report of REPORT_PATHS) {
            const reply = await w.get(report, w.ana);
            assert.equal(reply.status, 200, report);
            assert.equal(reply.headers.get("x-cache"), null);
        }
        assert.equal(
            ((await w.get("balance", w.ana)).body.data as Body & { period: Body }).period.expensesInCents,
            900,
        );
    });
    await withCachedApp(OPTIONS, async (app) => {
        const w = await setup(app);
        await w.spend({ amountInCents: 900 });
        await warm(w, "balance", w.ana);
        if (!app.redis) throw new Error("redis double expected");
        app.redis.failure = new Error("redis exploded");
        for (const report of REPORT_PATHS) {
            const reply = await w.get(report, w.ana);
            assert.equal(reply.status, 200, report);
        }
        assert.equal(
            ((await w.get("balance", w.ana)).body.data as Body & { period: Body }).period.expensesInCents,
            900,
        );
    });
});

void test("R6/R10: el payload cacheado no contiene datos personales y personal refleja un movimiento nuevo sin esperar el TTL", async () => {
    await withCachedApp(OPTIONS, async (app) => {
        const w = await setup(app);
        const secret = await w.account(w.beto, { name: "Cuenta personal secreta", balanceInCents: 424_242 });
        await w.spend({ amountInCents: 100, shares: [[w.beto, 100]] });
        await warm(w, "balance", w.beto);
        await warm(w, "distribucion-gastos", w.beto);
        const stored = app.redis ? [...app.redis.entries.values()].map((entry) => entry.value).join("\n") : "";
        assert.ok(stored.length > 0);
        for (const forbidden of ["Cuenta personal secreta", "424242", secret.id, "assetsInCents", "netWorthInCents"]) {
            assert.ok(!stored.includes(forbidden), forbidden);
        }

        const personal = async (): Promise<number> => {
            const reply = await w.get("distribucion-gastos", w.beto);
            return ((reply.body.data as Body).personal as Body).totalInCents as number;
        };
        assert.equal(await personal(), 0);
        await app.repos.movementRepository.save(
            Movement.create({
                id: randomUUID(),
                accountId: secret.id,
                type: MovementType.EXPENSE,
                amountInCents: 321,
                description: "nuevo",
                date: new Date("2026-11-12T12:00:00Z"),
            }),
        );
        assert.equal(await xcache(w, "distribucion-gastos", w.beto), "HIT");
        assert.equal(await personal(), 321);
    });
});

void test("R10: la clave no depende del solicitante: un miembro y otro comparten el calculo del hogar pero no el personal", async () => {
    await withCachedApp(OPTIONS, async (app) => {
        const w = await setup(app);
        await w.account(w.ana, { name: "Ana", balanceInCents: 1000, type: AccountType.DEBIT });
        await w.account(w.beto, { name: "Beto", balanceInCents: 2000, type: AccountType.DEBIT });
        const fromAna = await w.get("balance", w.ana);
        const fromBeto = await w.get("balance", w.beto);
        assert.equal(fromBeto.headers.get("x-cache"), "HIT");
        assert.deepEqual((fromAna.body.data as Body).household, (fromBeto.body.data as Body).household);
        assert.equal((((fromAna.body.data as Body).personal as Body).accounts as Body[])[0].name, "Ana");
        assert.equal((((fromBeto.body.data as Body).personal as Body).accounts as Body[])[0].name, "Beto");
    });
});
