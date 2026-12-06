import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { MemoryUnitOfWork } from "../src/infrastructure/memory/memory-unit-of-work.js";
import { GROUP, expense, uid } from "./contracts/household-projection-contract.js";
import { makeAuditEntry } from "./support/audit-log.js";
import { makeEvent } from "./support/domain-events.js";

void test("si snapshot falla la cola se libera y la siguiente transacción corre", async () => {
    let fail = true;
    const store = {
        snapshot: () => {
            if (fail) {
                throw new Error("snapshot roto");
            }
        },
        rollback: () => undefined,
    };
    const uow = new MemoryUnitOfWork([store]);

    await assert.rejects(() => uow.run(() => Promise.resolve(1)), /snapshot roto/);

    fail = false;
    const result = await Promise.race([
        uow.run(() => Promise.resolve("ok")),
        new Promise((resolve) =>
            setTimeout(() => {
                resolve("bloqueada");
            }, 500),
        ),
    ]);
    assert.equal(result, "ok");
});

void test("R6: afterCommit corre el hook tras el commit y no antes", async () => {
    const uow = new MemoryUnitOfWork([]);
    const seen: string[] = [];
    await uow.run(() => {
        uow.afterCommit(() => seen.push("hook"));
        seen.push("cuerpo");
        return Promise.resolve();
    });
    assert.deepEqual(seen, ["cuerpo", "hook"]);
});

void test("R6: tras un rollback el hook se descarta", async () => {
    const uow = new MemoryUnitOfWork([]);
    const seen: string[] = [];
    await assert.rejects(
        () =>
            uow.run(() => {
                uow.afterCommit(() => seen.push("hook"));
                return Promise.reject(new Error("falla"));
            }),
        /falla/,
    );
    assert.deepEqual(seen, []);
    await uow.run(() => Promise.resolve());
    assert.deepEqual(seen, []);
});

void test("R6: en una transaccion anidada el hook corre una vez, tras la exterior", async () => {
    const uow = new MemoryUnitOfWork([]);
    const seen: string[] = [];
    await uow.run(async () => {
        await uow.run(() => {
            uow.afterCommit(() => seen.push("interior"));
            return Promise.resolve();
        });
        seen.push("fin del exterior");
    });
    assert.deepEqual(seen, ["fin del exterior", "interior"]);
});

void test("R6: un fallo posterior al anidado descarta tambien el hook del anidado", async () => {
    const uow = new MemoryUnitOfWork([]);
    const seen: string[] = [];
    await assert.rejects(() =>
        uow.run(async () => {
            await uow.run(() => {
                uow.afterCommit(() => seen.push("interior"));
                return Promise.resolve();
            });
            throw new Error("falla exterior");
        }),
    );
    assert.deepEqual(seen, []);
});

void test("R6: sin transaccion activa el hook se ejecuta de inmediato", () => {
    const uow = new MemoryUnitOfWork([]);
    const seen: string[] = [];
    uow.afterCommit(() => seen.push("hook"));
    assert.deepEqual(seen, ["hook"]);
});

void test("R6: los hooks de transacciones concurrentes no se mezclan", async () => {
    const uow = new MemoryUnitOfWork([]);
    const seen: string[] = [];
    const a = uow.run(async () => {
        uow.afterCommit(() => seen.push("a"));
        await new Promise((resolve) => setTimeout(resolve, 5));
    });
    const b = uow.run(() => {
        uow.afterCommit(() => seen.push("b"));
        return Promise.reject(new Error("b falla"));
    });
    await Promise.allSettled([a, b]);
    assert.deepEqual(seen, ["a"]);
});

void test("R8: la lista de stores de createMemoryRepositories revierte el repositorio de auditoria junto al de eventos", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await repos.eventRepository.append(makeEvent());
                await repos.auditLogRepository.append(makeAuditEntry());
                throw new Error("falla");
            }),
        /falla/,
    );
    assert.equal((await repos.eventRepository.readAfter(0, 10)).length, 0);
    assert.equal((await repos.auditLogRepository.search({ visibility: { kind: "all" }, page: 1, limit: 10 })).total, 0);
});

void test("R13: la lista de stores de createMemoryRepositories revierte la proyeccion (filas y checkpoint) junto al log", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await repos.eventRepository.append(makeEvent());
                await repos.householdProjectionRepository.upsertExpense(expense({ id: uid(10) }), 1);
                await repos.householdProjectionRepository.advanceCheckpoint(1);
                throw new Error("falla");
            }),
        /falla/,
    );
    assert.equal((await repos.eventRepository.readAfter(0, 10)).length, 0);
    assert.equal(await repos.householdProjectionRepository.checkpoint(), 0);
    assert.equal((await repos.householdProjectionRepository.summarize(GROUP, {})).expenses.count, 0);
});

void test("R13: commit se notifica a los stores que lo piden solo tras confirmar y no tras un rollback", async () => {
    const calls: string[] = [];
    const store = {
        snapshot: () => calls.push("snapshot"),
        rollback: () => calls.push("rollback"),
        commit: () => calls.push("commit"),
    };
    const uow = new MemoryUnitOfWork([store]);
    await uow.run(() => Promise.resolve());
    await assert.rejects(() => uow.run(() => Promise.reject(new Error("falla"))), /falla/);
    assert.deepEqual(calls, ["snapshot", "commit", "snapshot", "rollback"]);
});
