import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { contracted, dropQueueKeys, prepareDatabase, startRealServer } from "../support/e2e-flow.js";
import type { RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";

const API = "/api/v1";

let server: RealServer;

before(async () => {
    await prepareDatabase();
    server = await startRealServer();
});

after(async () => {
    await server.stop();
    await dropQueueKeys(server.queuePrefix);
});

const call = (
    token: string | undefined,
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
) => contracted(server.base, method, path, token, body, headers);

void test("E2E gastos del hogar: alta con clave, repetición, lista con total y nombre, 422 con razón", async () => {
    const email = `ana-${randomUUID().slice(0, 8)}@example.test`;
    const created = await call(undefined, "POST", `${API}/auth/register`, { email, password: PASSWORD, name: "Ana" });
    assert.equal(created.status, 201);
    const userId = (created.body.user as { id: string }).id;
    const login = await call(undefined, "POST", `${API}/auth/login`, { email, password: PASSWORD });
    const token = login.body.accessToken as string;
    const group = await call(token, "POST", `${API}/grupohogares`, { name: "Casa" });
    assert.equal(group.status, 201);
    const categories = await call(token, "GET", `${API}/categoriagastos`);
    const category = (categories.body.data as { id: string; name: string }[])[0];

    const body = {
        groupId: String(group.body.id),
        categoryId: category.id,
        description: "Cena",
        amountInCents: 1_234,
        splitType: "equal",
        participants: [{ userId }],
    };
    const headers = { "Idempotency-Key": "e2e-gasto-0001" };
    const first = await call(token, "POST", `${API}/gastos/repartir`, body, headers);
    assert.equal(first.status, 201);
    const again = await call(token, "POST", `${API}/gastos/repartir`, body, headers);
    assert.equal(again.status, 200);
    assert.equal(again.body.id, first.body.id);

    const list = await call(token, "GET", `${API}/gastos?grupo=${body.groupId}`);
    assert.equal(list.body.total, 1);
    assert.equal(list.body.totalInCents, 1_234);
    assert.equal((list.body.data as { categoryName: string }[])[0].categoryName, category.name);

    const rejected = await call(token, "POST", `${API}/gastos/repartir`, { ...body, categoryId: randomUUID() });
    assert.equal(rejected.status, 422);
    assert.equal((rejected.body.error as { details: { reason: string }[] }).details[0].reason, "unknown_category");
});
