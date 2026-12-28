import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { DEMO_USER_ID } from "../contracts/fixtures.js";
import { addExpense } from "../support/report-facts.js";
import { dropQueueKeys, startRealServer } from "../support/e2e-flow.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

async function staleRequest(): Promise<string> {
    const { repos } = await createPostgresBackend(dataSource);
    const key = randomUUID();
    await repos.expenseRequestRepository.save({
        userId: DEMO_USER_ID,
        key,
        fingerprint: "f",
        expenseId: (await addExpense(repos, { amountInCents: 100 })).id,
        createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
    });
    return key;
}

const exists = async (id: string): Promise<boolean> =>
    (await dataSource.query<unknown[]>(`SELECT 1 FROM solicitudes_gasto WHERE clave = $1`, [id])).length === 1;

void test("N99 R15, R16: el servidor limpia al arrancar y DATA_RETENTION_ENABLED=false lo apaga", async () => {
    const stale = await staleRequest();
    const disabled = await startRealServer({ DATA_RETENTION_ENABLED: "false" });
    await new Promise((resolve) => setTimeout(resolve, 500));
    await disabled.stop();
    assert.equal(await exists(stale), true);
    assert.ok(!disabled.output().includes("data_retention"));
    await dropQueueKeys(disabled.queuePrefix);

    const server = await startRealServer();
    try {
        const [line] = await server.waitForOutput(/\{[^\n]*"event":"data_retention_swept"[^\n]*\}/);
        const swept = JSON.parse(line) as { deleted: Record<string, number>; databaseBytes: number };
        assert.equal(swept.deleted.expense_requests, 1);
        assert.equal(swept.deleted.dead_letters, 0);
        assert.ok(swept.databaseBytes > 0);
        assert.equal(await exists(stale), false);
    } finally {
        await server.stop();
        await dropQueueKeys(server.queuePrefix);
    }
});
