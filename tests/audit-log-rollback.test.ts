import { test } from "node:test";
import assert from "node:assert/strict";
import type { UnitOfWork } from "../src/application/unit-of-work.js";
import { AccountType } from "../src/domain/enums.js";
import type { IAuditLogRepository } from "../src/domain/repositories/audit-log-repository.js";
import { withEntities } from "./support/entities-support.js";
import type { EntitiesApp } from "./support/entities-support.js";
import { createMemoryRepositories, seedAccount, startTestAppWith } from "./helpers.js";
import { allEntries, allEvents } from "./support/audit-log.js";
import { settlementWorld } from "./support/settlement-http.js";

function quiet<T>(run: () => Promise<T>): Promise<T> {
    const original = console.error;
    console.error = () => undefined;
    return run().finally(() => {
        console.error = original;
    });
}

// Escribe de verdad y despues lanza: prueba que el rollback de la UoW cubre la entrada ya insertada.
function failingAfterAppend(inner: IAuditLogRepository): IAuditLogRepository {
    return {
        append: async (entry) => {
            await inner.append(entry);
            throw new Error("auditoria rota tras el append");
        },
        eraseActor: () => Promise.resolve(),
        search: (query) => inner.search(query),
    };
}

function failingAfterOperation(inner: UnitOfWork): UnitOfWork {
    return {
        run: (operation) =>
            inner.run(async () => {
                await operation();
                throw new Error("fallo tras el record");
            }),
        afterCommit: (hook) => inner.afterCommit?.(hook),
    };
}

async function assertEmpty(repos: ReturnType<typeof createMemoryRepositories>): Promise<void> {
    assert.deepEqual(await allEvents(repos.eventRepository), []);
    assert.deepEqual(await allEntries(repos.auditLogRepository), []);
}

const expenseCount = async (app: EntitiesApp, groupId: string): Promise<number> =>
    (await app.repos.expenseRepository.search({ page: 1, limit: 10, groupId })).total;

async function postExpense(app: EntitiesApp, h: Awaited<ReturnType<typeof settlementWorld>>) {
    return app.call("POST", "/api/v1/gastos", h.carla, {
        groupId: h.group.id,
        categoryId: await app.firstCategoryId(),
        description: "Compra",
        amountInCents: 300,
        split: [
            { userId: h.carla.user.id, amountInCents: 200 },
            { userId: h.beto.user.id, amountInCents: 100 },
        ],
    });
}

void test("R5: un repositorio de auditoria que lanza tras el append revierte el gasto, su evento y su entrada", async () => {
    await withEntities(
        async (app) => {
            const h = await settlementWorld(app, 0);
            const reply = await quiet(() => postExpense(app, h));
            assert.equal(reply.status, 500);
            assert.doesNotMatch(JSON.stringify(reply.body), /auditoria rota/);
            assert.equal(await expenseCount(app, h.group.id), 0);
            assert.deepEqual(await app.repos.crossBalanceRepository.findByGroup(h.group.id), []);
            await assertEmpty(app.repos);
        },
        (repos) => ({ auditLogRepository: failingAfterAppend(repos.auditLogRepository) }),
    );
});

void test("R5: una liquidacion cuya auditoria falla no deja liquidacion, historial, evento ni entrada", async () => {
    await withEntities(
        async (app) => {
            const h = await settlementWorld(app, 0);
            const reply = await quiet(() =>
                app.call("POST", "/api/v1/liquidacionpagos", h.ana, {
                    groupId: h.group.id,
                    fromUserId: h.beto.user.id,
                    toUserId: h.carla.user.id,
                    amountInCents: 40,
                }),
            );
            assert.equal(reply.status, 500);
            assert.equal(
                (await app.repos.settlementRepository.search({ page: 1, limit: 10, groupId: h.group.id })).total,
                0,
            );
            await assertEmpty(app.repos);
        },
        (repos) => ({ auditLogRepository: failingAfterAppend(repos.auditLogRepository) }),
    );
});

void test("R5: un movimiento y una cuenta cuya auditoria falla dejan saldo, movimiento, cuenta, eventos y entradas intactos", async () => {
    const repos = createMemoryRepositories();
    const app = await startTestAppWith(repos, { auditLogRepository: failingAfterAppend(repos.auditLogRepository) });
    try {
        const account = await seedAccount(repos, { name: "Debito", type: AccountType.DEBIT });
        const movement = await quiet(() =>
            app.api(`/accounts/${account.id}/movements`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ type: "INCOME", amountInCents: 500, description: "x" }),
            }),
        );
        assert.equal(movement.status, 500);
        assert.equal((await repos.accountRepository.findById(account.id))?.currentBalance.amountInCents, 0);
        assert.deepEqual(await repos.movementRepository.findByAccount(account.id), []);

        const created = await quiet(() =>
            app.api(`/accounts`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ name: "Nueva", type: "DEBIT" }),
            }),
        );
        assert.equal(created.status, 500);
        assert.equal((await repos.accountRepository.findByUser(account.userId)).length, 1);
        await assertEmpty(repos);
    } finally {
        await app.close();
    }
});

void test("R5: un fallo de la operacion posterior al record descarta el gasto, el evento y la entrada", async () => {
    await withEntities(
        async (app) => {
            const h = await settlementWorld(app, 0);
            const reply = await quiet(() => postExpense(app, h));
            assert.equal(reply.status, 500);
            assert.equal(await expenseCount(app, h.group.id), 0);
            await assertEmpty(app.repos);
        },
        (repos) => ({ unitOfWork: failingAfterOperation(repos.unitOfWork) }),
    );
});

void test("R5: un fallo posterior al record en un movimiento no deja evento ni entrada", async () => {
    const repos = createMemoryRepositories();
    const app = await startTestAppWith(repos, { unitOfWork: failingAfterOperation(repos.unitOfWork) });
    try {
        const account = await seedAccount(repos, { name: "Debito", type: AccountType.DEBIT });
        const response = await quiet(() =>
            app.api(`/accounts/${account.id}/movements`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ type: "INCOME", amountInCents: 500, description: "x" }),
            }),
        );
        assert.equal(response.status, 500);
        await assertEmpty(repos);
    } finally {
        await app.close();
    }
});

void test("R5: un fallo de auditoria con mensaje interno responde 500 generico sin filtrarlo y revierte la operacion", async () => {
    const repos = createMemoryRepositories();
    const app = await startTestAppWith(repos, {
        auditLogRepository: {
            append: () => Promise.reject(new Error("passwordHash en el estado")),
            eraseActor: () => Promise.resolve(),
            search: (query) => repos.auditLogRepository.search(query),
        },
    });
    try {
        const response = await quiet(() =>
            app.api(`/accounts`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ name: "Cuenta", type: "DEBIT" }),
            }),
        );
        assert.equal(response.status, 500);
        assert.doesNotMatch(await response.text(), /passwordHash/);
        await assertEmpty(repos);
    } finally {
        await app.close();
    }
});

void test("R5/R7/E4: tras un rollback la secuencia de auditoria no se reutiliza en memory (estrictamente creciente, como un BIGSERIAL)", async () => {
    const repos = createMemoryRepositories();
    const state = { fail: true };
    const flaky: IAuditLogRepository = {
        append: async (entry) => {
            const stored = await repos.auditLogRepository.append(entry);
            if (state.fail) throw new Error("falla");
            return stored;
        },
        eraseActor: () => Promise.resolve(),
        search: (query) => repos.auditLogRepository.search(query),
    };
    const app = await startTestAppWith(repos, { auditLogRepository: flaky });
    try {
        const send = () =>
            app.api(`/accounts`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ name: "Cuenta", type: "DEBIT" }),
            });
        assert.equal((await quiet(send)).status, 500);
        state.fail = false;
        assert.equal((await send()).status, 201);
        const sequences = (await allEntries(repos.auditLogRepository)).map((stored) => stored.sequence);
        assert.equal(sequences.length, 1);
        assert.ok(sequences[0] > 1, "la secuencia consumida por el intento revertido no se reutiliza");
        assert.deepEqual(
            (await allEvents(repos.eventRepository)).map((stored) => stored.sequence),
            [1],
        );
    } finally {
        await app.close();
    }
});

void test("R5: los 4xx y las lecturas no dejan entrada aunque el repositorio de auditoria fallaria si se le llamara", async () => {
    const repos = createMemoryRepositories();
    const tripwire: IAuditLogRepository = {
        append: () => Promise.reject(new Error("no deberia llamarse")),
        eraseActor: () => Promise.resolve(),
        search: (query) => repos.auditLogRepository.search(query),
    };
    const app = await startTestAppWith(repos, { auditLogRepository: tripwire });
    try {
        const invalid = await app.api(`/accounts`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: "" }),
        });
        assert.equal(invalid.status, 400);
        assert.equal((await app.api(`/accounts`)).status, 200);
        assert.equal((await app.api(`/accounts/${crypto.randomUUID()}`)).status, 404);
        await assertEmpty(repos);
    } finally {
        await app.close();
    }
});
