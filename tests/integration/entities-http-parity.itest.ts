import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import { seedFixtures } from "../contracts/fixtures.js";
import { defineEntitiesHttpParityScenarios, recordEntitiesTranscript } from "../contracts/entities-http-parity.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineEntitiesHttpParityScenarios("postgres", () => createPostgresBackend(dataSource));

void test("memoria y Postgres responden lo mismo, con el mismo código y cuerpo, en cada paso del recorrido", async () => {
    const memory = await recordEntitiesTranscript(async () => {
        const repos = createMemoryRepositories({ seedCatalog: false });
        await seedFixtures(repos);
        return { repos, dispose: () => Promise.resolve() };
    });
    const postgres = await recordEntitiesTranscript(() => createPostgresBackend(dataSource));
    assert.ok(memory.length > 70);
    assert.equal(postgres.length, memory.length);
    for (const [index, step] of memory.entries()) {
        assert.deepEqual(postgres[index], step, `paso ${String(index)}: ${step.label}`);
    }
});
