import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { DEFAULT_RESOURCE_LIMITS } from "../src/application/resource-limits.js";
import { WriteQuota } from "../src/application/write-quota.js";
import { UserRole } from "../src/domain/enums.js";
import type { LimitedResource } from "../src/domain/errors.js";
import { startAuthedApp } from "./support/authed-app.js";

const USER_RESOURCES: LimitedResource[] = [
    "accounts",
    "households",
    "installment_purchases",
    "contacts_active",
    "contacts_total",
    "recurring_payments",
    "personal_debts",
    "personal_categories",
    "personal_categories_total",
];
const HOUSEHOLD_RESOURCES: LimitedResource[] = [
    "household_members",
    "household_invitations",
    "budgets",
    "shopping_lists",
    "loans",
    "investments",
    "household_debts",
    "household_categories",
    "household_categories_total",
];

const rows = (resources: LimitedResource[], used: Partial<Record<LimitedResource, number>>) =>
    resources.map((resource) => ({ resource, used: used[resource] ?? 0, limit: DEFAULT_RESOURCE_LIMITS[resource] }));

void test("N99 R18: GET /limites informa cupo y recursos propios sin consumirlo, para cualquier rol", async () => {
    const app = await startAuthedApp({ writeQuota: new WriteQuota(new MemoryLoginAttemptStore(), 10) });
    try {
        assert.equal((await app.api("/cuentas", { method: "POST", body: { name: "A", type: "CASH" } })).status, 201);
        for (let i = 0; i < 2; i += 1) await app.api("/limites");
        const response = await app.api("/limites");
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const body = (await response.json()) as { writes: Record<string, number>; resources: unknown };
        assert.deepEqual([body.writes.used, body.writes.limit], [1, 10]);
        assert.ok(body.writes.resetInSeconds > 86_000);
        assert.deepEqual(body.resources, rows(USER_RESOURCES, { accounts: 1, personal_categories: 6 }));
        const reader = await app.session(UserRole.READER);
        assert.equal((await app.api("/limites", { token: reader.token })).status, 200);
        assert.equal((await app.api("/limites", { token: null })).status, 401);
        assert.equal((await app.api("/limites?x=1")).status, 400);
        const wrong = await app.api("/limites", { method: "DELETE" });
        assert.equal(wrong.status, 405);
        assert.equal(wrong.headers.get("allow"), "GET, HEAD");
    } finally {
        await app.close();
    }
});

void test("N99 R18: sin cupo configurado writes es null", async () => {
    const app = await startAuthedApp();
    try {
        const body = (await (await app.api("/limites")).json()) as { writes: unknown };
        assert.equal(body.writes, null);
    } finally {
        await app.close();
    }
});

void test("N99 R19: GET /grupos/{id}/limites para miembros; ajeno 403", async () => {
    const app = await startAuthedApp();
    try {
        const created = await app.api("/grupohogares", { method: "POST", body: { name: "Casa" } });
        const { id } = (await created.json()) as { id: string };
        await app.api("/listas-compras", { method: "POST", body: { groupId: id, name: "Super" } });
        const response = await app.api(`/grupos/${id}/limites`);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
            resources: rows(HOUSEHOLD_RESOURCES, { household_members: 1, shopping_lists: 1, household_categories: 7 }),
        });
        const stranger = await app.session();
        assert.equal((await app.api(`/grupos/${id}/limites`, { token: stranger.token })).status, 403);
        assert.equal((await app.api(`/grupos/${id}/limites`, { token: null })).status, 401);
        assert.equal((await app.api(`/grupos/${id}/limites`, { method: "POST" })).status, 405);
    } finally {
        await app.close();
    }
});
