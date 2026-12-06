import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import { HouseholdProjectionRunner } from "../src/application/projections/household-projection-runner.js";
import type { StoredDomainEvent } from "../src/domain/entities/domain-event.js";
import { SettlementStatus } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { allEvents } from "./support/audit-log.js";
import { summaryWorld } from "./support/summary-world.js";
import { wrapProjection } from "./support/projection-log.js";

const boom = (): Promise<never> => Promise.reject(new Error("projection store is down"));

void test("R5/R15: con un almacen de proyeccion que lanza, las escrituras HTTP siguen dando 2xx y quedan en el log", async () => {
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
        logged.push(JSON.stringify(args));
    };
    try {
        await withEntities(
            async (app) => {
                const w = await summaryWorld(app);
                const id = await w.spend(w.carla, 1000);
                const settlement = await w.create(40);
                await w.advance(settlement, SettlementStatus.NOTIFIED);
                assert.equal(
                    (await app.call("PATCH", `/api/v1/gastos/${id}`, w.ana, { description: "x" })).status,
                    200,
                );
                assert.equal((await app.call("DELETE", `/api/v1/gastos/${id}`, w.carla)).status, 204);
                await new Promise((resolve) => setTimeout(resolve, 20));
                const types = (await allEvents(app.repos.eventRepository)).map((stored) => stored.event.type);
                assert.deepEqual(types, [
                    "expense.created",
                    "settlement.created",
                    "settlement.status_changed",
                    "expense.updated",
                    "expense.deleted",
                ]);
                assert.ok(logged.some((line) => line.includes("projection_failed")));
                assert.doesNotMatch(logged.join(""), /projection store is down|Compra privada/);
            },
            (repos) => {
                const projection = wrapProjection(repos.householdProjectionRepository, {
                    lockCheckpoint: boom,
                    checkpoint: boom,
                    upsertExpense: boom,
                    upsertSettlement: boom,
                    advanceCheckpoint: boom,
                });
                return {
                    householdProjectionRepository: projection,
                    eventBus: new DomainEventBus(),
                };
            },
        );
    } finally {
        console.error = original;
    }
});

void test("R16: el runner inyectado se suscribe exactamente una vez al bus de la app", async () => {
    class Counting extends HouseholdProjectionRunner {
        handled: StoredDomainEvent[] = [];
        override handle(stored: StoredDomainEvent): void {
            this.handled.push(stored);
            super.handle(stored);
        }
    }
    let runner!: Counting;
    await withEntities(
        async (app) => {
            const w = await summaryWorld(app);
            await w.spend(w.carla, 1000);
            await runner.idle();
            assert.equal(runner.handled.length, 1);
            const reply = await app.call("GET", `/api/v1/grupos/${w.group.id}/resumen`, w.ana);
            assert.equal(((reply.body.data as Body).expenses as Body).totalInCents, 1000);
        },
        (repos) => {
            runner = new Counting({
                events: repos.eventRepository,
                projection: repos.householdProjectionRepository,
                unitOfWork: repos.unitOfWork,
            });
            return { eventBus: new DomainEventBus(), projectionRunner: runner };
        },
    );
});

void test("R16: sin runner inyectado createApp construye uno y lo suscribe: el resumen converge solo", async () => {
    await withEntities(async (app) => {
        const w = await summaryWorld(app);
        await w.spend(w.carla, 1000);
        let stale = true;
        let total = 0;
        for (let attempt = 0; attempt < 100 && stale; attempt += 1) {
            const reply = await app.call("GET", `/api/v1/grupos/${w.group.id}/resumen`, w.ana);
            const data = reply.body.data as Body;
            total = (data.expenses as Body).totalInCents as number;
            stale = (data.consistency as Body).stale as boolean;
            if (stale) await new Promise((resolve) => setTimeout(resolve, 5));
        }
        assert.equal(stale, false);
        assert.equal(total, 1000);
    });
});

void test("R15: la proyeccion no cambia el modelo de escritura: los eventos y los gastos son los mismos con y sin runner", async () => {
    const snapshots: string[] = [];
    for (const withRunner of [true, false]) {
        await withEntities(
            async (app) => {
                const w = await summaryWorld(app);
                await w.spend(w.carla, 1000);
                const reply = await app.call("GET", `/api/v1/gastos?grupo=${w.group.id}`, w.ana);
                const events = (await allEvents(app.repos.eventRepository)).map((stored) => stored.event.type);
                snapshots.push(JSON.stringify({ status: reply.status, total: reply.body.total, events }));
            },
            (repos) =>
                withRunner
                    ? {}
                    : {
                          householdProjectionRepository: wrapProjection(repos.householdProjectionRepository, {
                              lockCheckpoint: boom,
                          }),
                      },
        );
    }
    assert.equal(snapshots[0], snapshots[1]);
});
