import { test } from "node:test";
import assert from "node:assert/strict";
import { householdDebtSnapshot } from "../src/application/event-snapshots.js";
import { HouseholdDebt } from "../src/domain/entities/household-debt.js";
import { rows } from "./support/entities-support.js";
import { withHouseholdDebtWorld } from "./support/household-debt-http.js";

const EVENTS = "/api/v1/eventos?agregado=household_debt&limit=100";
const SNAPSHOT_KEYS = [
    "amountInCents",
    "cancelledAt",
    "collectedInCents",
    "createdAt",
    "creditorUserId",
    "debtorUserId",
    "disputedAt",
    "dueDate",
    "expenseId",
    "groupId",
    "id",
    "settledAt",
    "status",
    "updatedAt",
];

void test("R18: cada hecho emite su evento propio, visible solo para quien lo realizo", async () => {
    await withHouseholdDebtWorld(async (w, app) => {
        const first = await w.debt();
        await w.collect(w.beto, String(first.id), 1_000);
        await w.collect(w.beto, String(first.id), 2_000);
        const second = await w.debt();
        await w.dispute(w.carla, String(second.id));
        await w.resolve(w.beto, String(second.id), "CANCEL");
        const third = await w.debt();
        await w.dispute(w.carla, String(third.id));
        await w.withdraw(w.carla, String(third.id));
        await w.cancel(w.beto, String(third.id));

        const typesOf = async (who: typeof w.beto) =>
            rows((await app.call("GET", EVENTS, who)).body)
                .reverse()
                .map((event) => event.type);
        assert.deepEqual(await typesOf(w.beto), [
            "household_debt.created",
            "household_debt.collected",
            "household_debt.collected",
            "household_debt.settled",
            "household_debt.created",
            "household_debt.dispute_resolved",
            "household_debt.created",
            "household_debt.cancelled",
        ]);
        assert.deepEqual(await typesOf(w.carla), [
            "household_debt.disputed",
            "household_debt.disputed",
            "household_debt.dispute_withdrawn",
        ]);
        for (const who of [w.ana, w.dora, w.lector, w.admin]) {
            assert.equal((await app.call("GET", EVENTS, who)).body.total, 0);
        }
        const events = rows((await app.call("GET", EVENTS, w.beto)).body);
        for (const event of events) {
            assert.equal(event.aggregate, "household_debt");
            assert.equal(event.actorId, w.beto.user.id);
            assert.equal(event.groupId, w.group.id);
        }
    });
});

void test("R18: las instantaneas llevan solo la lista blanca; concepto, notas y motivo no entran en eventos ni en la bitacora", async () => {
    await withHouseholdDebtWorld(async (w, app) => {
        const debt = await w.debt(w.beto, w.newExpenseBody({ concept: "confidencial-xyz", notes: "notas-privadas" }));
        await w.dispute(w.carla, String(debt.id), "motivo-privado");
        await w.resolve(w.beto, String(debt.id), "KEEP");
        await w.collect(w.beto, String(debt.id), 3_000);

        const stored = (await app.repos.eventRepository.readAfter(0, 100)).filter(
            ({ event }) => event.aggregate === "household_debt",
        );
        assert.equal(stored.length, 5);
        for (const { event } of stored) {
            for (const state of [event.before, event.after]) {
                if (state !== null) assert.deepEqual(Object.keys(state).sort(), SNAPSHOT_KEYS);
            }
        }
        const audits = await app.repos.auditLogRepository.search({ page: 1, limit: 100, visibility: { kind: "all" } });
        assert.doesNotMatch(
            JSON.stringify([stored, audits.items.map((item) => item.entry.toProps())]),
            /confidencial-xyz|notas-privadas|motivo-privado/,
        );
        const audit = await app.call("GET", "/api/v1/bitacora?entidad=household_debt", w.admin);
        assert.equal(audit.body.total, 0);
    });
});

void test("R18: householdDebtSnapshot ignora concepto, notas y motivo de la disputa", () => {
    const id = crypto.randomUUID();
    const debt = HouseholdDebt.create({
        id,
        groupId: id,
        expenseId: id,
        creditorUserId: id,
        debtorUserId: crypto.randomUUID(),
        createdBy: id,
        concept: "privado",
        notes: "reservadas",
        amountInCents: 10,
    }).dispute("secreto", new Date());
    assert.deepEqual(Object.keys(householdDebtSnapshot(debt)).sort(), SNAPSHOT_KEYS);
    assert.doesNotMatch(JSON.stringify(householdDebtSnapshot(debt)), /privado|reservadas|secreto/);
});

void test("R18: un fallo del sink revierte el alta, el cobro, la disputa y la anulacion sin dejar eventos ni saldos", async () => {
    let failing = false;
    await withHouseholdDebtWorld(
        async (w, app) => {
            const original = console.error;
            console.error = () => undefined;
            try {
                const debt = await w.debt();
                const id = String(debt.id);
                const before = (await app.repos.eventRepository.readAfter(0, 100)).length;
                const nets = await w.nets();
                failing = true;
                assert.equal((await w.create(w.beto)).status, 500);
                assert.equal((await w.collect(w.beto, id, 100)).status, 500);
                assert.equal((await w.dispute(w.carla, id)).status, 500);
                assert.equal((await w.cancel(w.beto, id)).status, 500);
                failing = false;
                const stored = (await w.get(w.beto, id)).body;
                assert.deepEqual([stored.status, stored.collectedInCents], ["ACTIVE", 0]);
                assert.equal((await w.list(w.beto)).body.total, 1);
                assert.deepEqual(await w.nets(), nets);
                assert.equal((await app.repos.eventRepository.readAfter(0, 100)).length, before);
            } finally {
                console.error = original;
            }
        },
        { eventSinks: [{ onRecorded: () => (failing ? Promise.reject(new Error("sink roto")) : Promise.resolve()) }] },
    );
});
