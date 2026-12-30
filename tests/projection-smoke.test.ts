import { test } from "node:test";
import assert from "node:assert/strict";
import { SettlementStatus } from "../src/domain/enums.js";
import { startEntitiesApp } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { oracleSummary } from "./support/household-summary-oracle.js";
import { newRunner } from "./support/projection.js";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import { joinByInvitation } from "./support/invitations.js";

void test("R19: registro, login, hogar, gasto y liquidacion por HTTP real dan el resumen esperado, 401 sin token y 403 ajeno", async () => {
    let runner!: ReturnType<typeof newRunner>;
    const app = await startEntitiesApp((repos) => {
        runner = newRunner(repos);
        return { eventBus: new DomainEventBus(), projectionRunner: runner };
    });
    const call = async (method: string, path: string, token?: string, body?: unknown) => {
        const response = await app.send(method, path, { token, body });
        const text = await response.text();
        return { status: response.status, body: (text ? JSON.parse(text) : {}) as Body };
    };
    try {
        const password = "Clave-Centinela-1234";
        const join = async (email: string) => {
            const registered = await call("POST", "/api/v1/auth/register", undefined, {
                email,
                password,
                name: email.split("@")[0],
            });
            assert.equal(registered.status, 201, JSON.stringify(registered.body));
            const login = await call("POST", "/api/v1/auth/login", undefined, { email, password });
            assert.equal(login.status, 200);
            const token = String(login.body.accessToken);
            const me = await call("GET", "/api/v1/auth/me", token);
            return { token, id: ((me.body.data ?? me.body) as { id: string }).id };
        };
        const ana = await join("ana-resumen@example.com");
        const beto = await join("beto-resumen@example.com");
        const ajeno = await join("ajeno-resumen@example.com");

        const group = await call("POST", "/api/v1/grupohogares", ana.token, { name: "Casa" });
        assert.equal(group.status, 201, JSON.stringify(group.body));
        const groupId = String(group.body.id);
        await joinByInvitation(
            (path, body) => call("POST", path, ana.token, body),
            (path, body) => call("POST", path, beto.token, body),
            groupId,
        );
        const categoryId = await app.firstCategoryId();
        const expense = await call("POST", "/api/v1/gastos", ana.token, {
            groupId,
            categoryId,
            description: "Super",
            amountInCents: 900,
            split: [
                { userId: ana.id, amountInCents: 600 },
                { userId: beto.id, amountInCents: 300 },
            ],
        });
        assert.equal(expense.status, 201, JSON.stringify(expense.body));
        const settlement = await call("POST", "/api/v1/liquidaciones", ana.token, {
            groupId,
            fromUserId: beto.id,
            toUserId: ana.id,
            amountInCents: 120,
        });
        assert.equal(settlement.status, 201, JSON.stringify(settlement.body));

        await runner.idle();
        const reply = await call("GET", `/api/v1/grupos/${groupId}/resumen`, beto.token);
        assert.equal(reply.status, 200);
        const data = reply.body.data as Body;
        assert.deepEqual(data.expenses, {
            count: 1,
            totalInCents: 900,
            byCategory: [{ categoryId, categoryName: "Alimentos", count: 1, totalInCents: 900 }],
            byPayer: [{ userId: ana.id, count: 1, totalInCents: 900 }],
        });
        const settlements = data.settlements as { pendingCount: number; pendingInCents: number; byStatus: Body[] };
        assert.equal(settlements.pendingCount, 1);
        assert.equal(settlements.pendingInCents, 120);
        assert.equal(
            settlements.byStatus.find((entry) => entry.status === SettlementStatus.CALCULATED_PENDING)?.count,
            1,
        );
        assert.deepEqual(data.consistency, { mode: "eventual", stale: false });
        const expected = await oracleSummary(app.repos, groupId);
        const [bucket] = expected.expenses.byCategory;
        assert.deepEqual(data.expenses, {
            ...expected.expenses,
            byCategory: [{ ...bucket, categoryName: "Alimentos" }],
        });
        assert.deepEqual(data.settlements, expected.settlements);

        assert.equal((await call("GET", `/api/v1/grupos/${groupId}/resumen`)).status, 401);
        assert.equal((await call("GET", `/api/v1/grupos/${groupId}/resumen`, ajeno.token)).status, 403);
    } finally {
        await app.close();
    }
});
