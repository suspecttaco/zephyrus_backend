import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { DEMO_USER_ID, seedFixtures } from "./contracts/fixtures.js";
import {
    defineSupportRequestRepositoryContract,
    supportChange,
} from "./contracts/support-request-repository-contract.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineSupportRequestRepositoryContract("memory", memoryBackend);

void test("R24: el rollback de la unidad de trabajo descarta la solicitud", async () => {
    const { repos } = await memoryBackend();
    const request = supportChange(DEMO_USER_ID, 0);
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await repos.supportRequestRepository.insert(request);
                throw new Error("falla");
            }),
        /falla/,
    );
    assert.equal(await repos.supportRequestRepository.findById(request.id), null);
});
