import { test } from "node:test";
import assert from "node:assert/strict";
import { Contact } from "../src/domain/entities/contact.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { defineContactRepositoryContract } from "./contracts/contact-repository-contract.js";
import { DEMO_USER_ID, seedFixtures } from "./contracts/fixtures.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

defineContactRepositoryContract("memory", memoryBackend);

void test("R9: el rollback de la unidad de trabajo descarta el alta y restaura la edicion", async () => {
    const { repos } = await memoryBackend();
    const create = (name: string) => Contact.create({ id: crypto.randomUUID(), ownerUserId: DEMO_USER_ID, name });
    const contact = create("Ana");
    await repos.contactRepository.save(contact);
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await repos.contactRepository.save(contact.rename("Ana Maria"));
                await repos.contactRepository.save(create("Otro"));
                throw new Error("falla");
            }),
        /falla/,
    );
    assert.deepEqual(await repos.contactRepository.countByOwner(DEMO_USER_ID), { active: 1, total: 1 });
    assert.equal((await repos.contactRepository.findById(contact.id))?.name, "Ana");
});
