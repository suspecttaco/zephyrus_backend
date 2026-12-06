import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import {
    defineHouseholdProjectionContract,
    expense,
    GROUP,
    settlement,
    uid,
} from "./contracts/household-projection-contract.js";

defineHouseholdProjectionContract("memory", () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    return Promise.resolve({ repos, dispose: () => Promise.resolve() });
});

void test("R13: createMemoryRepositories expone el repositorio de la proyeccion, independiente por instancia", async () => {
    const first = createMemoryRepositories();
    const second = createMemoryRepositories();
    await first.householdProjectionRepository.upsertExpense(expense({ id: uid(10) }), 1);
    assert.equal((await first.householdProjectionRepository.summarize(GROUP, {})).expenses.count, 1);
    assert.equal((await second.householdProjectionRepository.summarize(GROUP, {})).expenses.count, 0);
});

void test("R13: un rollback tras reset restaura filas y checkpoint", async () => {
    const { householdProjectionRepository: projection, unitOfWork } = createMemoryRepositories();
    await projection.upsertExpense(expense({ id: uid(10), amountInCents: 40 }), 1);
    await projection.upsertSettlement(settlement({ id: uid(20) }), 2);
    await projection.advanceCheckpoint(2);
    await assert.rejects(
        () =>
            unitOfWork.run(async () => {
                await projection.reset();
                throw new Error("falla");
            }),
        /falla/,
    );
    assert.equal(await projection.checkpoint(), 2);
    const summary = await projection.summarize(GROUP, {});
    assert.equal(summary.expenses.totalInCents, 40);
    assert.equal(summary.settlements.pendingCount, 1);
});

void test("R7/R13: mientras una transaccion reescribe la proyeccion un lector ve el estado confirmado y tras confirmar el nuevo", async () => {
    const { householdProjectionRepository: projection, unitOfWork } = createMemoryRepositories();
    await projection.upsertExpense(expense({ id: uid(10), amountInCents: 40 }), 1);
    await projection.advanceCheckpoint(1);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const running = unitOfWork.run(async () => {
        await projection.reset();
        await projection.upsertExpense(expense({ id: uid(11), amountInCents: 7 }), 5);
        await gate;
    });
    await Promise.resolve();
    assert.equal((await projection.summarize(GROUP, {})).expenses.totalInCents, 40);
    assert.equal(await projection.checkpoint(), 1);
    release();
    await running;
    assert.equal((await projection.summarize(GROUP, {})).expenses.totalInCents, 7);
});
