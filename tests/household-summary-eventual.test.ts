import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import { HouseholdProjectionRunner } from "../src/application/projections/household-projection-runner.js";
import type { StoredDomainEvent } from "../src/domain/entities/domain-event.js";
import { withEntities } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { summaryWorld } from "./support/summary-world.js";

// Retiene los despertares: simula una entrega lenta o perdida entre el commit y la proyeccion.
class HeldRunner extends HouseholdProjectionRunner {
    held: StoredDomainEvent[] = [];
    holding = true;

    override handle(stored: StoredDomainEvent): void {
        if (this.holding) this.held.push(stored);
        else super.handle(stored);
    }

    release(): void {
        this.holding = false;
        for (const stored of this.held.splice(0)) super.handle(stored);
    }
}

const summaryPath = (groupId: string) => `/api/v1/grupos/${groupId}/resumen`;

void test("R8: un GET justo tras el 2xx da el estado anterior con stale true y, liberado el despertar e idle, el nuevo con stale false", async () => {
    let runner!: HeldRunner;
    await withEntities(
        async (app) => {
            const w = await summaryWorld(app);
            runner.release();
            await runner.idle();
            runner.holding = true;

            const before = await app.call("GET", summaryPath(w.group.id), w.ana);
            const consistencyBefore = (before.body.data as Body).consistency as Body;
            assert.deepEqual(consistencyBefore, { mode: "eventual", stale: false });

            await w.spend(w.carla, 1000);
            const during = await app.call("GET", summaryPath(w.group.id), w.ana);
            assert.equal(during.status, 200);
            const duringData = during.body.data as Body;
            assert.equal((duringData.expenses as Body).count, 0);
            assert.deepEqual(duringData.consistency, { mode: "eventual", stale: true });

            runner.release();
            await runner.idle();
            const after = await app.call("GET", summaryPath(w.group.id), w.ana);
            const afterData = after.body.data as Body;
            assert.equal((afterData.expenses as Body).count, 1);
            assert.equal((afterData.expenses as Body).totalInCents, 1000);
            assert.deepEqual(afterData.consistency, { mode: "eventual", stale: false });
        },
        (repos) => {
            runner = new HeldRunner({
                events: repos.eventRepository,
                projection: repos.householdProjectionRepository,
                unitOfWork: repos.unitOfWork,
            });
            return { eventBus: new DomainEventBus(), projectionRunner: runner };
        },
    );
});

void test("R8: una entrega perdida se recupera con un catchUp sin nuevo despertar", async () => {
    let runner!: HeldRunner;
    await withEntities(
        async (app) => {
            const w = await summaryWorld(app);
            await w.spend(w.carla, 400);
            assert.equal(runner.held.length > 0, true);
            runner.held.length = 0;
            await runner.catchUp();
            const reply = await app.call("GET", summaryPath(w.group.id), w.ana);
            const data = reply.body.data as Body;
            assert.equal((data.expenses as Body).totalInCents, 400);
            assert.deepEqual(data.consistency, { mode: "eventual", stale: false });
        },
        (repos) => {
            runner = new HeldRunner({
                events: repos.eventRepository,
                projection: repos.householdProjectionRepository,
                unitOfWork: repos.unitOfWork,
            });
            return { eventBus: new DomainEventBus(), projectionRunner: runner };
        },
    );
});

void test("R8: stale es global y conservador: la actividad de otro hogar lo vuelve true", async () => {
    let runner!: HeldRunner;
    await withEntities(
        async (app) => {
            const mine = await summaryWorld(app);
            const other = await summaryWorld(app);
            runner.release();
            await runner.idle();
            runner.holding = true;
            await other.spend(other.carla, 800);
            const reply = await app.call("GET", summaryPath(mine.group.id), mine.ana);
            const data = reply.body.data as Body;
            assert.equal((data.expenses as Body).totalInCents, 0);
            assert.deepEqual(data.consistency, { mode: "eventual", stale: true });
        },
        (repos) => {
            runner = new HeldRunner({
                events: repos.eventRepository,
                projection: repos.householdProjectionRepository,
                unitOfWork: repos.unitOfWork,
            });
            return { eventBus: new DomainEventBus(), projectionRunner: runner };
        },
    );
});
