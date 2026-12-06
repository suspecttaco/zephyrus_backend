import { test } from "node:test";
import assert from "node:assert/strict";
import { createPersistence } from "../src/infrastructure/persistence.js";
import { makeAuditEntry } from "./support/audit-log.js";
import { makeSecurityEntry } from "./support/security-audit.js";
import { makeEvent } from "./support/domain-events.js";
import { GROUP, expense, uid } from "./contracts/household-projection-contract.js";
import { definePersistenceChecks } from "./contracts/persistence-contract.js";

void test("la persistencia en memoria expone los repositorios, ping inmediato y close idempotente", async () => {
    const persistence = await createPersistence({ driver: "memory" });
    for (const repository of [
        persistence.accountRepository,
        persistence.movementRepository,
        persistence.installmentPurchaseRepository,
        persistence.userRepository,
        persistence.groupRepository,
        persistence.groupMembershipRepository,
        persistence.expenseCategoryRepository,
        persistence.expenseRepository,
        persistence.expenseParticipationRepository,
        persistence.settlementRepository,
        persistence.budgetRepository,
        persistence.crossBalanceRepository,
        persistence.eventRepository,
        persistence.auditLogRepository,
        persistence.householdProjectionRepository,
    ]) {
        assert.equal(typeof repository, "object");
    }
    await persistence.ping();
    await persistence.close();
    await persistence.close();
    await persistence.ping();
});

void test("la persistencia en memoria arranca con el catálogo base de categorías", async () => {
    const persistence = await createPersistence({ driver: "memory" });
    assert.equal((await persistence.expenseCategoryRepository.list({ page: 1, limit: 50 })).total, 7);
});

void test("R23: la persistencia en memoria entrega un repositorio de eventos que comparte la UoW", async () => {
    const persistence = await createPersistence({ driver: "memory" });
    const event = makeEvent();
    await assert.rejects(() =>
        persistence.unitOfWork.run(async () => {
            await persistence.eventRepository.append(event);
            throw new Error("revierte");
        }),
    );
    assert.deepEqual(await persistence.eventRepository.readAfter(0, 10), []);
    await persistence.unitOfWork.run(async () => {
        await persistence.eventRepository.append(event);
    });
    assert.equal((await persistence.eventRepository.readAfter(0, 10)).length, 1);
});

void test("R13: la persistencia en memoria entrega un repositorio de proyeccion que comparte la UoW y revierte con ella", async () => {
    const persistence = await createPersistence({ driver: "memory" });
    const projection = persistence.householdProjectionRepository;
    await assert.rejects(() =>
        persistence.unitOfWork.run(async () => {
            await projection.upsertExpense(expense({ id: uid(10) }), 1);
            await projection.advanceCheckpoint(1);
            throw new Error("revierte");
        }),
    );
    assert.equal(await projection.checkpoint(), 0);
    assert.equal((await projection.summarize(GROUP, {})).expenses.count, 0);
    await persistence.unitOfWork.run(async () => {
        await projection.upsertExpense(expense({ id: uid(10) }), 1);
        await projection.advanceCheckpoint(1);
    });
    assert.equal(await projection.checkpoint(), 1);
    assert.equal((await projection.summarize(GROUP, {})).expenses.count, 1);
});

void test("R17: la persistencia en memoria entrega un repositorio de auditoria que comparte la UoW", async () => {
    const persistence = await createPersistence({ driver: "memory" });
    const entry = makeAuditEntry();
    await assert.rejects(() =>
        persistence.unitOfWork.run(async () => {
            await persistence.auditLogRepository.append(entry);
            throw new Error("revierte");
        }),
    );
    assert.equal(
        (await persistence.auditLogRepository.search({ visibility: { kind: "all" }, page: 1, limit: 10 })).total,
        0,
    );
    await persistence.unitOfWork.run(async () => {
        await persistence.auditLogRepository.append(entry);
    });
    assert.equal(
        (await persistence.auditLogRepository.search({ visibility: { kind: "all" }, page: 1, limit: 10 })).total,
        1,
    );
});

void test("R14/R18: la persistencia en memoria expone un repositorio de seguridad que no participa en el rollback", async () => {
    const persistence = await createPersistence({ driver: "memory" });
    await assert.rejects(() =>
        persistence.unitOfWork.run(async () => {
            await persistence.auditLogRepository.append(makeAuditEntry());
            await persistence.securityAuditRepository.append(makeSecurityEntry());
            throw new Error("revierte");
        }),
    );
    const page = await persistence.auditLogRepository.search({ visibility: { kind: "all" }, page: 1, limit: 10 });
    assert.deepEqual(
        page.items.map((record) => record.kind),
        ["security"],
    );
});

definePersistenceChecks("memoria", () => createPersistence({ driver: "memory" }));
