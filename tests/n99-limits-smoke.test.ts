import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { WriteQuota } from "../src/application/write-quota.js";
import { RunDataRetention } from "../src/application/data-retention.js";
import { createLogger } from "../src/application/logging/logger.js";
import { startTestApp } from "./helpers.js";
import { assertLimitReached, cashAccount, created, send, total } from "./support/limits-world.js";

void test("N99 smoke: consultar el uso, llegar al tope y agotar el cupo diario", async () => {
    const app = await startTestApp({
        limits: { accounts: 1 },
        writeQuota: new WriteQuota(new MemoryLoginAttemptStore(), 2),
    });
    try {
        await created(app, "/cuentas", cashAccount());
        assertLimitReached(await send(app, "POST", "/cuentas", cashAccount()), "accounts", 1);
        const limits = await send(app, "GET", "/limites");
        const resources = limits.body.resources as { resource: string; used: number; limit: number }[];
        assert.deepEqual(resources[0], { resource: "accounts", used: 1, limit: 1 });
        assert.equal((await send(app, "POST", "/cuentas", cashAccount())).status, 429);

        const report = await new RunDataRetention(
            app.repos.dataRetentionRepository,
            undefined,
            createLogger({ level: "silent" }),
        ).execute({ now: new Date("2030-01-01T00:00:00.000Z") });
        assert.deepEqual(report.failed, []);
        assert.equal(await total(app, "/cuentas"), 1);
    } finally {
        await app.close();
    }
});
