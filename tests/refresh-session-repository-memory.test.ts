import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { RefreshSession } from "../src/domain/entities/refresh-session.js";
import { hashRefreshToken } from "../src/domain/refresh-token.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineRefreshSessionRepositoryContract } from "./contracts/refresh-session-repository-contract.js";
import { DEMO_USER_ID, seedFixtures } from "./contracts/fixtures.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineRefreshSessionRepositoryContract("memory", memoryBackend);

void test("R10: el rollback de la unidad de trabajo descarta el alta y restaura el consumo de un token", async () => {
    const { repos } = await memoryBackend();
    const sessions = repos.refreshSessionRepository;
    const lifetimes = { idleTtlMs: 86_400_000, absoluteTtlMs: 5 * 86_400_000 };
    const now = new Date("2026-03-03T09:00:00.000Z");
    const root = RefreshSession.open(
        {
            id: randomUUID(),
            familyId: randomUUID(),
            userId: DEMO_USER_ID,
            tokenHash: hashRefreshToken("r".repeat(43)),
            accessTokenId: randomUUID(),
            accessExpiresAt: now,
        },
        lifetimes,
        now,
    );
    await sessions.insert(root);
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await sessions.markUsed(root.id, now);
                const { child } = root.rotate(
                    {
                        id: randomUUID(),
                        tokenHash: hashRefreshToken("c".repeat(43)),
                        accessTokenId: randomUUID(),
                        accessExpiresAt: now,
                    },
                    lifetimes,
                    now,
                );
                await sessions.insert(child);
                throw new Error("falla");
            }),
        /falla/,
    );
    assert.equal((await sessions.findByHashForUpdate(root.tokenHash))?.usedAt, null);
    assert.equal(await sessions.findByHashForUpdate(hashRefreshToken("c".repeat(43))), null);
});
