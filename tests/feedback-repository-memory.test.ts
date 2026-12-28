import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineFeedbackRepositoryContract } from "./contracts/feedback-repository-contract.js";
import { DEMO_USER_ID, seedFixtures } from "./contracts/fixtures.js";
import { newFeedback } from "./support/feedback-support.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineFeedbackRepositoryContract("memory", memoryBackend);

void test("R13: el rollback de la unidad de trabajo descarta el alta", async () => {
    const { repos } = await memoryBackend();
    const feedback = newFeedback({ userId: DEMO_USER_ID });
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await repos.feedbackRepository.create(feedback);
                throw new Error("falla");
            }),
        /falla/,
    );
    assert.equal(await repos.feedbackRepository.findById(feedback.id), null);
});
