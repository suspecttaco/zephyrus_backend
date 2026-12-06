import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineEventRepositoryContract } from "./contracts/event-repository-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";
import { makeEvent } from "./support/domain-events.js";

defineEventRepositoryContract("memory", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});

void test("R17: el repositorio de eventos participa en el rollback de la UoW, incluida la secuencia", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const kept = await repos.eventRepository.append(makeEvent());
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await repos.eventRepository.append(makeEvent());
                await repos.eventRepository.append(makeEvent());
                throw new Error("falla");
            }),
        /falla/,
    );
    const page = await repos.eventRepository.search({ page: 1, limit: 10, visibility: { kind: "all" } });
    assert.equal(page.total, 1);
    const next = await repos.eventRepository.append(makeEvent());
    assert.equal(next.sequence, kept.sequence + 1);
});

void test("R17: una UoW que confirma conserva los eventos", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await repos.unitOfWork.run(async () => {
        await repos.eventRepository.append(makeEvent());
    });
    assert.equal((await repos.eventRepository.readAfter(0, 10)).length, 1);
});

void test("R17: createMemoryRepositories expone el repositorio de eventos", () => {
    assert.equal(typeof createMemoryRepositories().eventRepository.append, "function");
});
