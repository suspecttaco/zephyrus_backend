import { test } from "node:test";
import assert from "node:assert/strict";
import { TransactionRetriesExhaustedError, UniqueConstraintViolationError } from "../src/domain/errors.js";
import { GroupRole } from "../src/domain/enums.js";
import type { IExpenseParticipationRepository } from "../src/domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../src/domain/repositories/expense-repository.js";
import { errorCode, withEntities } from "./support/entities-support.js";
import type { Body, EntitiesApp } from "./support/entities-support.js";
import { allEvents as storedEvents, allRecords } from "./support/audit-log.js";

type Fault = "expense-save" | "participation-save" | "balances" | "event" | "audit" | "unique-folio" | "retries";

const state: { armed: Fault | null; error: Error } = { armed: null, error: new Error("sin fallo") };

function arm(fault: Fault, error: Error = new Error("fallo inyectado")): void {
    state.armed = fault;
    state.error = error;
}

function disarm(): void {
    state.armed = null;
}

function wrap<T extends object>(target: T, faults: Partial<Record<string, Fault>>): T {
    return new Proxy(target, {
        get(inner, property) {
            const value: unknown = Reflect.get(inner, property, inner);
            if (typeof value !== "function") return value;
            const bound = (value as (...args: unknown[]) => unknown).bind(inner);
            const fault = faults[String(property)];
            if (fault === undefined) return bound;
            return (...args: unknown[]) => (state.armed === fault ? Promise.reject(state.error) : bound(...args));
        },
    });
}

async function quiet<T>(run: () => Promise<T>): Promise<T> {
    const original = console.error;
    console.error = () => undefined;
    try {
        return await run();
    } finally {
        console.error = original;
    }
}

async function withFaults(run: (app: EntitiesApp) => Promise<void>): Promise<void> {
    disarm();
    await withEntities(run, (repos) => ({
        expenseRepository: wrap<IExpenseRepository>(repos.expenseRepository, {
            save: "expense-save",
            nextFolio: "unique-folio",
        }),
        expenseParticipationRepository: wrap<IExpenseParticipationRepository>(repos.expenseParticipationRepository, {
            save: "participation-save",
        }),
        crossBalanceRepository: wrap(repos.crossBalanceRepository, { applyDeltas: "balances" }),
        eventRepository: wrap(repos.eventRepository, { append: "event" }),
        auditLogRepository: wrap(repos.auditLogRepository, { append: "audit" }),
        unitOfWork: {
            run: (operation) =>
                state.armed === "retries"
                    ? Promise.reject(new TransactionRetriesExhaustedError(3, "40001"))
                    : repos.unitOfWork.run(operation),
            afterCommit: (hook) => {
                repos.unitOfWork.afterCommit(hook);
            },
        },
    }));
}

async function footprint(app: EntitiesApp, groupId: string): Promise<unknown> {
    const { repos } = app;
    const expenses = await repos.expenseRepository.search({ page: 1, limit: 1000, groupId, includeDeleted: true });
    const shares = await repos.expenseParticipationRepository.list({ page: 1, limit: 1000, includeDeleted: true });
    return {
        expenses: expenses.items.map((expense) => [expense.id, expense.folio, expense.updatedAt.toISOString()]),
        participations: shares.items.map((share) => [share.id, share.amount.amountInCents]),
        balances: (await repos.crossBalanceRepository.findByGroup(groupId)).map((balance) => JSON.stringify(balance)),
        events: (await storedEvents(repos.eventRepository)).length,
        audit: (await allRecords(repos.auditLogRepository)).length,
    };
}

async function household(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
    const categoryId = await app.firstCategoryId();
    const create = (): Body => ({
        groupId: group.id,
        categoryId,
        description: "Super",
        amountInCents: 1000,
        split: [
            { userId: ana.user.id, amountInCents: 600 },
            { userId: beto.user.id, amountInCents: 400 },
        ],
    });
    const split = (): Body => ({
        groupId: group.id,
        categoryId,
        description: "Reparto",
        amountInCents: 1000,
        splitType: "equal",
        participants: [{ userId: ana.user.id }, { userId: beto.user.id }],
    });
    return { ana, beto, group, create, split, categoryId };
}

const FAULTS: [Fault, Error | undefined, number, string][] = [
    ["expense-save", undefined, 500, "internal_server_error"],
    ["participation-save", undefined, 500, "internal_server_error"],
    ["balances", undefined, 500, "internal_server_error"],
    ["event", undefined, 500, "internal_server_error"],
    ["audit", undefined, 500, "internal_server_error"],
    [
        "unique-folio",
        new UniqueConstraintViolationError("duplicate key value violates ux_gastos_grupo_folio"),
        409,
        "conflict",
    ],
    ["retries", undefined, 409, "conflict"],
];

for (const [fault, error, status, code] of FAULTS) {
    for (const route of ["/api/v1/gastos", "/api/v1/gastos/repartir"] as const) {
        void test(`un alta por ${route} que falla en ${fault} responde ${String(status)} sin dejar huérfanos y el siguiente alta recibe GAS-000001`, async () => {
            await withFaults(async (app) => {
                const h = await household(app);
                const before = await footprint(app, h.group.id);
                const body = route === "/api/v1/gastos" ? h.create() : h.split();
                arm(fault, error);
                const failed = await quiet(() => app.call("POST", route, h.ana, body));
                disarm();
                assert.equal(failed.status, status);
                assert.equal(errorCode(failed), code);
                assert.doesNotMatch(JSON.stringify(failed.body), /ux_gastos|duplicate key|fallo inyectado/);
                assert.deepEqual(await footprint(app, h.group.id), before);
                const next = await app.call("POST", route, h.ana, body);
                assert.equal(next.status, 201);
                assert.equal(next.body.folio, "GAS-000001");
            });
        });
    }
}

void test("una edición que falla deja el gasto, sus participaciones, saldos, eventos y bitácora sin cambios", async () => {
    await withFaults(async (app) => {
        const h = await household(app);
        const created = await app.call("POST", "/api/v1/gastos", h.ana, h.create());
        assert.equal(created.status, 201);
        const path = `/api/v1/gastos/${String(created.body.id)}`;
        for (const fault of ["expense-save", "participation-save", "balances", "event", "audit"] as const) {
            const before = await footprint(app, h.group.id);
            arm(fault);
            const failed = await quiet(() =>
                app.call("PATCH", path, h.ana, {
                    amountInCents: 2000,
                    split: [
                        { userId: h.ana.user.id, amountInCents: 1500 },
                        { userId: h.beto.user.id, amountInCents: 500 },
                    ],
                }),
            );
            disarm();
            assert.equal(failed.status, 500, fault);
            assert.deepEqual(await footprint(app, h.group.id), before, fault);
        }
        const kept = await app.call("GET", path, h.ana);
        assert.equal(kept.body.folio, "GAS-000001");
        assert.equal(kept.body.amountInCents, 1000);
    });
});

void test("una categoría que desaparece antes de guardar es un 409 sin gasto huérfano ni folio consumido", async () => {
    await withFaults(async (app) => {
        const h = await household(app);
        const before = await footprint(app, h.group.id);
        const { ForeignKeyViolationError } = await import("../src/domain/errors.js");
        arm("expense-save", new ForeignKeyViolationError("violates foreign key constraint fk_gastos_categoria"));
        const failed = await app.call("POST", "/api/v1/gastos", h.ana, h.create());
        disarm();
        assert.equal(failed.status, 409);
        assert.doesNotMatch(JSON.stringify(failed.body), /fk_gastos|foreign key/);
        assert.deepEqual(await footprint(app, h.group.id), before);
        assert.equal((await app.call("POST", "/api/v1/gastos", h.ana, h.create())).body.folio, "GAS-000001");
    });
});

void test("un reparto que excede el monto es un 422 de negocio y no consume folio", async () => {
    await withFaults(async (app) => {
        const h = await household(app);
        const before = await footprint(app, h.group.id);
        const invalid = await app.call("POST", "/api/v1/gastos", h.ana, {
            ...h.create(),
            split: [{ userId: h.ana.user.id, amountInCents: 1 }],
        });
        assert.equal(invalid.status, 422);
        assert.deepEqual(await footprint(app, h.group.id), before);
        assert.equal((await app.call("POST", "/api/v1/gastos", h.ana, h.create())).body.folio, "GAS-000001");
    });
});

void test("dos gastos con el mismo contenido son dos altas válidas con folios distintos", async () => {
    await withFaults(async (app) => {
        const h = await household(app);
        const first = await app.call("POST", "/api/v1/gastos", h.ana, h.create());
        const second = await app.call("POST", "/api/v1/gastos", h.ana, h.create());
        assert.deepEqual([first.status, second.status], [201, 201]);
        assert.deepEqual([first.body.folio, second.body.folio], ["GAS-000001", "GAS-000002"]);
    });
});
