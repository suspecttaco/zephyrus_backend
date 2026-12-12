import { test } from "node:test";
import assert from "node:assert/strict";
import { createPersistence } from "../../src/infrastructure/persistence.js";
import { createMemoryRepositories, readJson, startTestAppWith } from "../helpers.js";
import { openTestDataSource, resolveTestDatabase } from "./postgres-test-support.js";

async function databaseState(ping: () => Promise<void>): Promise<{ database: string; status: unknown }> {
    const app = await startTestAppWith(createMemoryRepositories(), {
        health: { database: ping },
        requestLogging: false,
    });
    try {
        const response = await fetch(`${app.baseURL}/api/v1/health`);
        assert.equal(response.status, 200);
        const body = await readJson(response);
        return { database: (body.services as Record<string, string>).database, status: body.status };
    } finally {
        await app.close();
    }
}

void test("health reporta database up con Postgres real y down al cerrar el pool, siempre con 200", async () => {
    // Con una base por archivo la base no existe ni esta migrada hasta que alguien lo hace.
    await (await openTestDataSource()).destroy();
    const persistence = await createPersistence({
        driver: "postgres",
        databaseUrl: resolveTestDatabase().url,
        poolMax: 2,
        connectTimeoutMs: 5000,
        applicationName: "zephyrus-api-health",
    });
    try {
        assert.deepEqual(await databaseState(() => persistence.ping()), { database: "up", status: "ok" });
    } finally {
        await persistence.close();
    }
    assert.deepEqual(await databaseState(() => persistence.ping()), { database: "down", status: "degraded" });
});
