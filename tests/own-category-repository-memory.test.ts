import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { User } from "../src/domain/entities/user.js";
import { erasureFor } from "./support/account-erasure-support.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { seedFixtures } from "./contracts/fixtures.js";
import { defineOwnCategoryRepositoryContract } from "./contracts/own-category-repository-contract.js";

defineOwnCategoryRepositoryContract("memory", async () => {
    const repos = createMemoryRepositories();
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});

void test("N101 R23: borrar la cuenta borra sus categorías personales y deja las del hogar", async () => {
    const repos = createMemoryRepositories();
    const user = User.create({ id: randomUUID(), email: "baja@example.test", passwordHash: "x", name: "Baja" });
    await repos.userRepository.save(user);
    const at = new Date("2026-12-29T10:00:00Z");
    const row = { base: null, archivedAt: null, createdAt: at, updatedAt: at };
    const personal = { ...row, id: randomUUID(), userId: user.id, groupId: null, name: "Mascotas" };
    const household = { ...row, id: randomUUID(), userId: null, groupId: randomUUID(), name: "Jardín" };
    await repos.ownCategoryRepository.save(personal);
    await repos.ownCategoryRepository.save(household);

    await erasureFor(repos).erase({ userId: user.id, actorId: user.id });

    assert.deepEqual(await repos.ownCategoryRepository.listByScope({ userId: user.id }), []);
    assert.deepEqual(await repos.ownCategoryRepository.listByScope({ groupId: household.groupId }), [household]);
});
