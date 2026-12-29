import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole } from "../src/domain/enums.js";
import type { Actor, Body } from "./support/entities-support.js";
import { cents, factsOf, rowsOf } from "./support/export-oracle.js";
import { readXlsx } from "./support/export-readers.js";
import { withCachedApp } from "./support/cache-http-support.js";
import type { CachedApp } from "./support/cache-http-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import type { ReportsHttpWorld } from "./support/reports-http.js";
import { joinByInvitation } from "./support/invitations.js";

const OPTIONS = { redis: true, withOutcomes: true } as const;
const MONTH = "mes=2026-11";

async function summary(w: ReportsHttpWorld, who: Actor, groupId?: string) {
    const reply = await w.download("excel", who, MONTH, groupId);
    assert.equal(reply.status, 200);
    const file = readXlsx(reply.bytes);
    const facts = factsOf(file.sheet("Resumen"));
    return {
        file,
        total: cents(facts.get("Gasto total")),
        count: Number(facts.get("Número de gastos")?.value),
        facts,
    };
}

function expenseBody(w: ReportsHttpWorld, payer: Actor, amount: number, split?: [Actor, number][]): Body {
    return {
        groupId: w.group.id,
        categoryId: w.categoryId,
        description: "Compra",
        amountInCents: amount,
        date: "2026-11-05T12:00:00Z",
        split: (split ?? [[payer, amount]]).map(([who, amountInCents]) => ({ userId: who.user.id, amountInCents })),
    };
}

void test("R12: crear, editar y borrar un gasto se refleja en el siguiente archivo", () =>
    withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        assert.equal((await summary(w, w.ana)).total, 0);
        assert.equal((await summary(w, w.ana)).total, 0);
        const created = await app.call("POST", "/api/v1/gastos", w.ana, expenseBody(w, w.ana, 1000));
        assert.equal(created.status, 201);
        const id = String(created.body.id);
        assert.deepEqual(await summary(w, w.ana).then(({ total, count }) => [total, count]), [1000, 1]);
        await summary(w, w.ana);
        const edited = await app.call("PATCH", `/api/v1/gastos/${id}`, w.ana, {
            amountInCents: 1500,
            split: [{ userId: w.ana.user.id, amountInCents: 1500 }],
        });
        assert.equal(edited.status, 200);
        assert.equal((await summary(w, w.ana)).total, 1500);
        await summary(w, w.ana);
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${id}`, w.ana)).status, 204);
        assert.deepEqual(await summary(w, w.ana).then(({ total, count }) => [total, count]), [0, 0]);
    }));

void test("R12: participaciones y presupuestos nuevos se reflejan en el siguiente archivo", () =>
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
        const owedByBeto = async (): Promise<number> => {
            const { file } = await summary(w, w.ana);
            const row = rowsOf(file.sheet("Distribución"), "Por persona")
                .slice(1)
                .find((candidate) => candidate[1]?.value === w.beto.user.id);
            return row ? cents(row[3]) : 0;
        };
        assert.equal(await owedByBeto(), 300);
        await owedByBeto();
        const [share] = (await app.repos.expenseParticipationRepository.findByExpense(expenseId)).filter(
            (item) => item.userId === w.beto.user.id,
        );
        assert.equal(
            (await app.call("PATCH", `/api/v1/participaciongastos/${share.id}`, w.ana, { amountInCents: 200 })).status,
            200,
        );
        assert.equal(await owedByBeto(), 200);
        await owedByBeto();
        assert.equal((await app.call("DELETE", `/api/v1/participaciongastos/${share.id}`, w.ana)).status, 204);
        assert.equal(await owedByBeto(), 0);

        const budgetLimit = async (): Promise<number> =>
            cents((await summary(w, w.ana)).facts.get("Presupuesto: límite"));
        assert.equal(await budgetLimit(), 0);
        await budgetLimit();
        const budget = await app.call("POST", "/api/v1/presupuestos", w.ana, {
            groupId: w.group.id,
            categoryId: w.categoryId,
            limitAmountInCents: 4200,
            periodStart: "2026-11-01T06:00:00Z",
            periodEnd: "2026-12-01T06:00:00Z",
        });
        assert.equal(budget.status, 201, JSON.stringify(budget.body));
        assert.equal(await budgetLimit(), 4200);
    }));

void test("R12: una liquidación que cambia saldos_cruzados se refleja en las deudas del siguiente archivo", () =>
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
        const owed = async (): Promise<number> =>
            cents((await summary(w, w.ana)).facts.get("Total adeudado entre miembros"));
        assert.equal(await owed(), 600);
        await owed();
        const settled = await app.call("POST", "/api/v1/liquidaciones/saldar", w.beto, {
            groupId: w.group.id,
            fromUserId: w.beto.user.id,
            toUserId: w.ana.user.id,
            amountInCents: 250,
        });
        assert.equal(settled.status, 201);
        assert.equal(await owed(), 350);
    }));

void test("R12: alta y baja de un miembro se reflejan en el siguiente archivo", () =>
    withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        const newcomer = await app.actor();
        const members = async (): Promise<number> => {
            const { file } = await summary(w, w.ana);
            return rowsOf(file.sheet("Balance"), "Saldo neto por miembro").slice(1).length;
        };
        assert.equal(await members(), 3);
        await members();
        await joinByInvitation(
            (path, body) => app.call("POST", path, w.ana, body),
            (path, body) => app.call("POST", path, newcomer, body),
            w.group.id,
        );
        assert.equal(await members(), 4);
        await members();
        const removed = await app.call(
            "DELETE",
            `/api/v1/grupohogares/${w.group.id}/miembros/${newcomer.user.id}`,
            w.ana,
        );
        assert.equal(removed.status, 204);
        assert.equal(await members(), 3);
    }));

void test("R12: escribir en un hogar no invalida la entrada de otro", () =>
    withCachedApp(OPTIONS, async (app: CachedApp) => {
        const w = await reportsHttpWorld(app);
        const other = await app.seedGroup(w.ajeno.user, [[w.beto.user, GroupRole.MEMBER]]);
        await summary(w, w.beto, other.id);
        const keysOf = (groupId: string): string[] =>
            app.redis ? [...app.redis.entries.keys()].filter((key) => key.includes(groupId)) : [];
        const before = keysOf(other.id);
        assert.ok(before.length > 0);
        await app.call("POST", "/api/v1/gastos", w.ana, expenseBody(w, w.ana, 700));
        assert.deepEqual(keysOf(other.id), before);
        assert.equal((await summary(w, w.ana)).total, 700);
    }));

void test("R12: sin caché o con la caché caída el archivo se genera sin error", async () => {
    await withCachedApp({ withOutcomes: true, config: { enabled: false } }, async (app) => {
        const w = await reportsHttpWorld(app);
        await w.spend({ amountInCents: 900 });
        assert.equal((await summary(w, w.ana)).total, 900);
        const pdf = await w.download("pdf", w.ana, MONTH);
        assert.equal(pdf.status, 200);
    });
    await withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        await w.spend({ amountInCents: 900 });
        await summary(w, w.ana);
        if (!app.redis) throw new Error("redis double expected");
        app.redis.failure = new Error("redis exploded");
        assert.equal((await summary(w, w.ana)).total, 900);
        assert.equal((await w.download("pdf", w.ana, MONTH)).status, 200);
    });
});

void test("R12: no se escribe ninguna entrada binaria en la caché: solo los datos de los reportes", () =>
    withCachedApp(OPTIONS, async (app) => {
        const w = await reportsHttpWorld(app);
        await w.spend({ amountInCents: 900 });
        await summary(w, w.ana);
        assert.equal((await w.download("pdf", w.ana, MONTH)).status, 200);
        const stored = app.redis ? [...app.redis.entries.entries()] : [];
        assert.ok(stored.length > 0);
        for (const [key, entry] of stored) {
            assert.ok(key.includes("rep:") || key.includes("cache:epoch"), key);
            const value = entry.value;
            assert.ok(!value.startsWith("PK") && !value.startsWith("%PDF"), key);
            assert.ok(!value.includes("[Content_Types]") && !value.includes("%%EOF"), key);
            assert.ok(value.length < 20_000, key);
        }
        const keys = stored.map(([key]) => key);
        assert.equal(
            keys.some((key) => /excel|pdf|xlsx|export/i.test(key)),
            false,
        );
    }));
