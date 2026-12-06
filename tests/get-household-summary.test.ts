import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { HouseholdProjectionRunner } from "../src/application/projections/household-projection-runner.js";
import type { AuthenticatedContext } from "../src/application/request-context.js";
import { GetHouseholdSummary } from "../src/application/use-cases/projections/get-household-summary.js";
import { UserRole } from "../src/domain/enums.js";
import { ForbiddenError, NotFoundError } from "../src/domain/errors.js";
import type { IHouseholdProjectionRepository } from "../src/domain/repositories/household-projection-repository.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, seedFixtures } from "./contracts/fixtures.js";
import { appendExpense, appendIgnored, wrapProjection } from "./support/projection-log.js";

const ctx = (ownerUserId: string, role: UserRole = UserRole.MEMBER): AuthenticatedContext => ({ ownerUserId, role });

async function setup(projectionOverride?: (inner: IHouseholdProjectionRepository) => IHouseholdProjectionRepository) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    const projection = projectionOverride?.(repos.householdProjectionRepository) ?? repos.householdProjectionRepository;
    const useCase = new GetHouseholdSummary(
        repos.groupRepository,
        repos.groupMembershipRepository,
        projection,
        repos.eventRepository,
    );
    const runner = new HouseholdProjectionRunner({
        events: repos.eventRepository,
        projection: repos.householdProjectionRepository,
        unitOfWork: repos.unitOfWork,
    });
    return { repos, useCase, runner };
}

void test("R10: un miembro recibe el resumen de su hogar con el groupId canonico", async () => {
    const { repos, useCase, runner } = await setup();
    await appendExpense(repos, { id: randomUUID(), groupId: DEMO_GROUP_ID, amountInCents: 250 });
    await runner.catchUp();
    const result = await useCase.execute({
        context: ctx(DEMO_USER_ID),
        groupId: DEMO_GROUP_ID.toUpperCase(),
        filter: {},
    });
    assert.equal(result.groupId, DEMO_GROUP_ID);
    assert.equal(result.summary.expenses.totalInCents, 250);
});

void test("R12: un hogar ajeno da Forbidden sin tocar la proyeccion ni el log", async () => {
    const touched: string[] = [];
    const { useCase } = await setup((inner) =>
        wrapProjection(inner, {
            checkpoint: () => {
                touched.push("checkpoint");
                return inner.checkpoint();
            },
            summarize: (groupId, filter) => {
                touched.push("summarize");
                return inner.summarize(groupId, filter);
            },
        }),
    );
    const outsider = randomUUID();
    await assert.rejects(
        () => useCase.execute({ context: ctx(outsider), groupId: DEMO_GROUP_ID, filter: {} }),
        ForbiddenError,
    );
    assert.deepEqual(touched, []);
});

void test("R12: un id inexistente o mal formado da Forbidden a un miembro y NotFound al administrador global", async () => {
    const { useCase } = await setup();
    for (const groupId of [randomUUID(), "no-es-uuid"]) {
        await assert.rejects(
            () => useCase.execute({ context: ctx(DEMO_USER_ID), groupId, filter: {} }),
            ForbiddenError,
            groupId,
        );
        await assert.rejects(
            () => useCase.execute({ context: ctx(randomUUID(), UserRole.HOUSEHOLD_ADMIN), groupId, filter: {} }),
            NotFoundError,
            groupId,
        );
    }
});

void test("R12: el administrador global ve el resumen de cualquier hogar existente", async () => {
    const { useCase } = await setup();
    const result = await useCase.execute({
        context: ctx(randomUUID(), UserRole.HOUSEHOLD_ADMIN),
        groupId: DEMO_GROUP_ID,
        filter: {},
    });
    assert.equal(result.groupId, DEMO_GROUP_ID);
});

void test("R8: stale es falso solo cuando el checkpoint alcanza el ultimo evento del log", async () => {
    const { repos, useCase, runner } = await setup();
    const read = () => useCase.execute({ context: ctx(DEMO_USER_ID), groupId: DEMO_GROUP_ID, filter: {} });
    assert.equal((await read()).stale, false);
    await appendExpense(repos, { id: randomUUID(), groupId: DEMO_GROUP_ID, amountInCents: 10 });
    assert.equal((await read()).stale, true);
    await runner.catchUp();
    assert.equal((await read()).stale, false);
    await appendIgnored(repos);
    assert.equal((await read()).stale, true);
});

void test("R8: el checkpoint se lee antes que el resumen", async () => {
    const order: string[] = [];
    const { useCase } = await setup((inner) =>
        wrapProjection(inner, {
            checkpoint: () => {
                order.push("checkpoint");
                return inner.checkpoint();
            },
            summarize: (groupId, filter) => {
                order.push("summarize");
                return inner.summarize(groupId, filter);
            },
        }),
    );
    await useCase.execute({ context: ctx(DEMO_USER_ID), groupId: DEMO_GROUP_ID, filter: {} });
    assert.deepEqual(order, ["checkpoint", "summarize"]);
});

void test("R8: un evento que llega entre la lectura del checkpoint y la del resumen no vuelve stale falso", async () => {
    const { repos, useCase } = await setup((inner) =>
        wrapProjection(inner, {
            summarize: async (groupId, filter) => {
                await appendExpense(repos, { id: randomUUID(), groupId: DEMO_GROUP_ID, amountInCents: 10 });
                return inner.summarize(groupId, filter);
            },
        }),
    );
    const result = await useCase.execute({ context: ctx(DEMO_USER_ID), groupId: DEMO_GROUP_ID, filter: {} });
    assert.equal(result.stale, true);
});

void test("R10: pasa el filtro from/to al almacen de la proyeccion", async () => {
    const seen: unknown[] = [];
    const { useCase } = await setup((inner) =>
        wrapProjection(inner, {
            summarize: (groupId, filter) => {
                seen.push(filter);
                return inner.summarize(groupId, filter);
            },
        }),
    );
    const from = new Date("2026-11-01T00:00:00.000Z");
    const to = new Date("2026-12-01T00:00:00.000Z");
    await useCase.execute({ context: ctx(DEMO_USER_ID), groupId: DEMO_GROUP_ID, filter: { from, to } });
    assert.deepEqual(seen, [{ from, to }]);
});
