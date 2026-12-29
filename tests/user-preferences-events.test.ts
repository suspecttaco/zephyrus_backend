import { test } from "node:test";
import assert from "node:assert/strict";
import { rows } from "./support/entities-support.js";
import { withPreferencesWorld } from "./support/user-preferences-http.js";

const EVENTS = "/api/v1/eventos?agregado=user_preferences";

void test("R12: el PATCH emite user_preferences.updated con actor y aggregateId del dueño, groupId nulo y changed ordenado", async () => {
    await withPreferencesWorld(async (world, app) => {
        await world.set(world.ana, { theme: "DARK", currency: "USD" });
        const reply = await app.call("GET", EVENTS, world.ana);
        assert.equal(reply.status, 200);
        const [event] = rows(reply.body);
        assert.equal(event.type, "user_preferences.updated");
        assert.equal(event.aggregate, "user_preferences");
        assert.equal(event.aggregateId, world.ana.user.id);
        assert.equal(event.actorId, world.ana.user.id);
        assert.equal(event.groupId, null);
        assert.deepEqual(event.payload, { changed: ["currency", "theme"] });
    });
});

void test("R12: before y after llevan solo la lista blanca de valores efectivos", async () => {
    await withPreferencesWorld(async (world, app) => {
        await world.set(world.ana, { currency: "USD" });
        const [{ event }] = await app.repos.eventRepository.readAfter(0, 10);
        for (const state of [event.before, event.after]) {
            assert.deepEqual(Object.keys(state ?? {}).sort(), [
                "cardCutOffReminders",
                "cardPaymentReminders",
                "currency",
                "debtReminders",
                "installmentChargeReminders",
                "locale",
                "palette",
                "recurringPaymentReminders",
                "reminderLeadDays",
                "theme",
                "timeZone",
                "userId",
            ]);
        }
        assert.equal((event.before as Record<string, unknown>).currency, "MXN");
        assert.equal((event.after as Record<string, unknown>).currency, "USD");
    });
});

void test("R12: el evento llega a la bitacora de auditoría propia y no a la de otro usuario ni al administrador", async () => {
    await withPreferencesWorld(async (world, app) => {
        await world.set(world.ana, { currency: "USD" });
        assert.equal((await app.call("GET", EVENTS, world.ana)).body.total, 1);
        for (const who of [world.beto, world.lector, world.admin]) {
            const reply = await app.call("GET", EVENTS, who);
            assert.equal(reply.status, 200);
            assert.equal(reply.body.total, 0);
            assert.equal((await app.call("GET", `/api/v1/eventos?agregadoId=${world.ana.user.id}`, who)).body.total, 0);
        }
        for (const query of ["entidad=user_preferences", `entidadId=${world.ana.user.id}`]) {
            const viaAdmin = await app.call("GET", `/api/v1/bitacora?${query}`, world.admin);
            assert.equal(viaAdmin.status, 200);
            assert.equal(viaAdmin.body.total, 0, query);
        }
        const own = await app.repos.auditLogRepository.search({
            page: 1,
            limit: 10,
            entity: "user_preferences",
            visibility: { kind: "all" },
        });
        assert.equal(own.total, 1);
    });
});

void test("R12: un fallo del sink revierte el PATCH y no deja fila ni evento", async () => {
    let failing = false;
    await withPreferencesWorld(
        async (world, app) => {
            const original = console.error;
            console.error = () => undefined;
            try {
                failing = true;
                assert.equal((await world.patch(world.ana, world.ana.user.id, { currency: "USD" })).status, 500);
                failing = false;
                assert.equal((await world.mine(world.ana)).body.currency, "MXN");
                assert.equal((await world.mine(world.ana)).body.updatedAt, null);
                assert.equal((await app.repos.eventRepository.readAfter(0, 100)).length, 0);
            } finally {
                console.error = original;
            }
        },
        { eventSinks: [{ onRecorded: () => (failing ? Promise.reject(new Error("sink roto")) : Promise.resolve()) }] },
    );
});

void test("N94 R8: cambiar la paleta emite changed [palette] con before y after efectivos, también en la bitácora propia", async () => {
    await withPreferencesWorld(async (world, app) => {
        await world.set(world.ana, { palette: "MARINO" });
        const [{ event }] = await app.repos.eventRepository.readAfter(0, 10);
        assert.deepEqual(event.payload, { changed: ["palette"] });
        assert.equal((event.before as Record<string, unknown>).palette, "BOSQUE");
        assert.equal((event.after as Record<string, unknown>).palette, "MARINO");
        const audited = await app.repos.auditLogRepository.search({
            page: 1,
            limit: 10,
            entity: "user_preferences",
            visibility: { kind: "all" },
        });
        assert.equal((audited.items[0].entry as { after: Record<string, unknown> }).after.palette, "MARINO");
        assert.equal((await app.call("GET", EVENTS, world.admin)).body.total, 0);
    });
});
