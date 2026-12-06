import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { InMemoryAuditLogRepository } from "../src/infrastructure/memory/in-memory-audit-log-repository.js";
import { defineSecurityAuditRepositoryContract } from "./contracts/security-audit-repository-contract.js";
import { seedFixtures } from "./contracts/fixtures.js";
import { makeAuditEntry } from "./support/audit-log.js";
import { allSecurity, makeSecurityEntry } from "./support/security-audit.js";

defineSecurityAuditRepositoryContract("memory", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
});

void test("R13: la entrada y el contenedor de seguridad almacenados estan congelados y mutarlos lanza TypeError", async () => {
    const audit = new InMemoryAuditLogRepository();
    const stored = await audit.append(makeSecurityEntry());
    assert.ok(Object.isFrozen(stored));
    assert.ok(Object.isFrozen(stored.entry));
    assert.throws(() => {
        (stored as { sequence: number }).sequence = 99;
    }, TypeError);
    assert.throws(() => {
        (stored.entry as { subject: string | null }).subject = "0000000000000000";
    }, TypeError);
    const [read] = (await audit.search({ visibility: { kind: "all" }, page: 1, limit: 5 })).items;
    assert.ok(Object.isFrozen(read));
    assert.throws(() => {
        (read.entry as { action: string }).action = "access.denied";
    }, TypeError);
});

void test("R14: el rollback de la UoW descarta las entradas de dominio y conserva las de seguridad", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await repos.auditLogRepository.append(makeAuditEntry());
                await repos.securityAuditRepository.append(makeSecurityEntry());
                throw new Error("falla");
            }),
        /falla/,
    );
    const page = await repos.auditLogRepository.search({ visibility: { kind: "all" }, page: 1, limit: 10 });
    assert.deepEqual(
        page.items.map((record) => record.kind),
        ["security"],
    );
});

void test("R14/E4: la secuencia no se restaura en el rollback y no se reutiliza", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const first = await repos.securityAuditRepository.append(makeSecurityEntry());
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await repos.auditLogRepository.append(makeAuditEntry());
                throw new Error("falla");
            }),
        /falla/,
    );
    const next = await repos.securityAuditRepository.append(makeSecurityEntry());
    assert.equal(next.sequence, first.sequence + 2);
});

void test("R7/R14: una entrada de seguridad escrita mientras otra transaccion revierte no se pierde", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const rolledBack = repos.unitOfWork.run(async () => {
        await repos.auditLogRepository.append(makeAuditEntry());
        await gate;
        throw new Error("falla");
    });
    const outcome = rolledBack.catch((error: unknown) => error);
    await repos.securityAuditRepository.append(makeSecurityEntry({ actorId: randomUUID() }));
    release();
    assert.ok((await outcome) instanceof Error);
    assert.equal((await allSecurity(repos.auditLogRepository)).length, 1);
    assert.equal((await repos.auditLogRepository.search({ visibility: { kind: "all" }, page: 1, limit: 10 })).total, 1);
});

void test("R14: createMemoryRepositories expone el mismo repositorio para dominio y seguridad", () => {
    const repos = createMemoryRepositories();
    assert.equal(repos.securityAuditRepository, repos.auditLogRepository);
});
