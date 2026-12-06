import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { InMemoryAuditLogRepository } from "../src/infrastructure/memory/in-memory-audit-log-repository.js";
import { defineAuditLogRepositoryContract } from "./contracts/audit-log-repository-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";
import { makeAuditEntry } from "./support/audit-log.js";

defineAuditLogRepositoryContract("memory", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});

void test("R8: la entrada y el contenedor almacenados estan congelados y mutarlos lanza TypeError", async () => {
    const audit = new InMemoryAuditLogRepository();
    const stored = await audit.append(makeAuditEntry({ after: { id: "x", anidado: { a: 1 } } }));
    assert.ok(Object.isFrozen(stored));
    assert.ok(Object.isFrozen(stored.entry));
    assert.throws(() => {
        (stored as { sequence: number }).sequence = 99;
    }, TypeError);
    assert.throws(() => {
        (stored.entry as { actorId: string }).actorId = "otro";
    }, TypeError);
    assert.throws(() => {
        (stored.entry.after as Record<string, unknown>).id = "otro";
    }, TypeError);
    const [read] = (await audit.search({ visibility: { kind: "all" }, page: 1, limit: 5 })).items;
    assert.ok(Object.isFrozen(read));
    assert.ok(Object.isFrozen(read.entry));
    assert.throws(() => {
        (read.entry as { action: string }).action = "account.deleted";
    }, TypeError);
});

void test("R8/E4: el rollback de la UoW descarta las entradas de dominio y no reutiliza la secuencia", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const kept = await repos.auditLogRepository.append(makeAuditEntry());
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await repos.auditLogRepository.append(makeAuditEntry());
                await repos.auditLogRepository.append(makeAuditEntry());
                throw new Error("falla");
            }),
        /falla/,
    );
    assert.equal((await repos.auditLogRepository.search({ visibility: { kind: "all" }, page: 1, limit: 10 })).total, 1);
    const next = await repos.auditLogRepository.append(makeAuditEntry());
    assert.equal(next.sequence, kept.sequence + 3);
});

void test("R8: una UoW que confirma conserva las entradas", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await repos.unitOfWork.run(async () => {
        await repos.auditLogRepository.append(makeAuditEntry());
    });
    assert.equal((await repos.auditLogRepository.search({ visibility: { kind: "all" }, page: 1, limit: 10 })).total, 1);
});

void test("R8: createMemoryRepositories expone el repositorio de auditoria y es independiente por instancia", async () => {
    const first = createMemoryRepositories();
    const second = createMemoryRepositories();
    assert.equal(typeof first.auditLogRepository.append, "function");
    await first.auditLogRepository.append(makeAuditEntry());
    assert.equal(
        (await second.auditLogRepository.search({ visibility: { kind: "all" }, page: 1, limit: 10 })).total,
        0,
    );
});
