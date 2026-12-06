import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rows, startEntitiesApp } from "./support/entities-support.js";
import type { EntitiesApp } from "./support/entities-support.js";
import { SECRETS, seedPrivacyWorld } from "./support/admin-privacy-world.js";
import type { PrivacyWorld } from "./support/admin-privacy-world.js";

const BASE = "/api/v1/eventos";

async function withWorld(run: (world: PrivacyWorld, app: EntitiesApp) => Promise<void>): Promise<void> {
    const app = await startEntitiesApp();
    try {
        await run(await seedPrivacyWorld(app), app);
    } finally {
        await app.close();
    }
}

const aggregates = (body: Record<string, unknown>): string[] => rows(body).map((item) => String(item.aggregate));

void test("R1: el administrador no ve account, movement ni installment_purchase de otros usuarios", async () => {
    await withWorld(async ({ admin }, app) => {
        const reply = await app.call("GET", `${BASE}?limit=100`, admin);
        assert.equal(reply.status, 200);
        const seen = new Set(aggregates(reply.body));
        assert.deepEqual([...seen].sort(), ["expense", "user"]);
        assert.equal(reply.body.total, rows(reply.body).length);
        assert.doesNotMatch(JSON.stringify(reply.body), new RegExp(Object.values(SECRETS).join("|")));
    });
});

void test("R1: agregado=account|movement|installment_purchase y agregadoId ajeno dan 200 con total 0", async () => {
    await withWorld(async ({ admin, anaAccountId, anaPurchaseId }, app) => {
        for (const aggregate of ["account", "movement", "installment_purchase"]) {
            const reply = await app.call("GET", `${BASE}?agregado=${aggregate}`, admin);
            assert.equal(reply.status, 200, aggregate);
            assert.deepEqual([reply.body.total, reply.body.data], [0, []], aggregate);
        }
        for (const id of [anaAccountId, anaPurchaseId]) {
            const reply = await app.call("GET", `${BASE}?agregadoId=${id}`, admin);
            assert.equal(reply.status, 200);
            assert.equal(reply.body.total, 0);
        }
        const typed = await app.call("GET", `${BASE}?tipo=account.created&sortBy=occurredAt&order=asc`, admin);
        assert.equal(typed.body.total, 0);
        const ranged = await app.call(
            "GET",
            `${BASE}?agregado=movement&from=2000-01-01T00:00:00Z&to=2999-01-01T00:00:00Z`,
            admin,
        );
        assert.equal(ranged.body.total, 0);
    });
});

void test("R1: el administrador ve lo compartido (gasto con grupo), user.role_changed y sus propios eventos personales", async () => {
    await withWorld(async ({ admin, groupId }, app) => {
        const byGroup = await app.call("GET", `${BASE}?grupo=${groupId}`, admin);
        assert.equal(byGroup.status, 200);
        assert.deepEqual(new Set(aggregates(byGroup.body)), new Set(["expense"]));
        const role = await app.call("GET", `${BASE}?tipo=user.role_changed`, admin);
        assert.equal(role.body.total, 1);
        const own = await app.call("POST", "/api/v1/accounts", admin, { name: "Cuenta del admin", type: "DEBIT" });
        assert.equal(own.status, 201);
        const mine = await app.call("GET", `${BASE}?agregado=account`, admin);
        assert.equal(mine.body.total, 1);
        assert.equal(rows(mine.body)[0].actorId, admin.user.id);
    });
});

void test("R4: limit=2 recorre solo los visibles y el total coincide con la suma de paginas", async () => {
    await withWorld(async ({ admin }, app) => {
        const all = await app.call("GET", `${BASE}?limit=100&order=asc`, admin);
        const total = Number(all.body.total);
        const seen: unknown[] = [];
        for (let page = 1; page <= Math.ceil(total / 2); page += 1) {
            seen.push(...rows((await app.call("GET", `${BASE}?limit=2&page=${String(page)}&order=asc`, admin)).body));
        }
        assert.equal(seen.length, total);
        assert.deepEqual(
            seen.map((item) => (item as { id: string }).id),
            rows(all.body).map((item) => item.id),
        );
    });
});

void test("R1: cada usuario sigue viendo solo lo suyo y sus hogares", async () => {
    await withWorld(async ({ ana, beto, anaAccountId }, app) => {
        const anaView = await app.call("GET", `${BASE}?limit=100`, ana);
        assert.ok(aggregates(anaView.body).includes("account"));
        const betoAccount = await app.call("GET", `${BASE}?agregadoId=${anaAccountId}`, beto);
        assert.equal(betoAccount.body.total, 0);
        const betoView = await app.call("GET", `${BASE}?agregado=account`, beto);
        assert.equal(betoView.body.total, 1);
    });
});

void test("R3: ListDomainEvents y ListAuditLogs no construyen la visibilidad all", () => {
    for (const file of ["events/list-domain-events.ts", "audit/list-audit-logs.ts"]) {
        const source = readFileSync(join(import.meta.dirname, "../src/application/use-cases", file), "utf8");
        assert.doesNotMatch(source, /kind:\s*["']all["']/, file);
    }
});
