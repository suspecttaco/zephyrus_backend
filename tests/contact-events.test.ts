import { test } from "node:test";
import assert from "node:assert/strict";
import { contactSnapshot } from "../src/application/event-snapshots.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { Contact } from "../src/domain/entities/contact.js";
import { rows } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { withContactWorld } from "./support/contact-http.js";

const EVENTS = "/api/v1/eventos?agregado=contact";
const SNAPSHOT_KEYS = ["archived", "id", "name"];

const CONTACT_TYPES = [
    DomainEventType.CONTACT_CREATED,
    DomainEventType.CONTACT_UPDATED,
    DomainEventType.CONTACT_ARCHIVED,
    DomainEventType.CONTACT_RESTORED,
    DomainEventType.CONTACT_DELETED,
];

void test("R12: el ciclo de vida emite los cinco eventos con actor dueno y groupId nulo, visibles en /eventos para su autor", async () => {
    await withContactWorld(async (world, app) => {
        const id = String((await world.contact(world.ana, { name: "Ana", email: "ana@example.com" })).id);
        await world.patch(world.ana, id, { name: "Ana Maria" });
        await world.archive(world.ana, id);
        await world.restore(world.ana, id);
        await world.remove(world.ana, id);

        const reply = await app.call("GET", `${EVENTS}&limit=100`, world.ana);
        assert.equal(reply.status, 200);
        const events = rows(reply.body).reverse();
        assert.deepEqual(
            events.map((event) => event.type),
            CONTACT_TYPES,
        );
        for (const event of events) {
            assert.equal(event.aggregate, "contact");
            assert.equal(event.aggregateId, id);
            assert.equal(event.actorId, world.ana.user.id);
            assert.equal(event.groupId, null);
        }
    });
});

void test("R12: las instantaneas del evento y de la bitacora solo llevan la lista blanca y nunca el correo", async () => {
    await withContactWorld(async (world, app) => {
        const id = String((await world.contact(world.ana, { name: "Ana", email: "secreto@example.com" })).id);
        await world.patch(world.ana, id, { name: "Ana Maria" });
        await world.archive(world.ana, id);

        const events = await app.repos.eventRepository.readAfter(0, 100);
        assert.equal(events.length, 3);
        for (const { event } of events) {
            for (const state of [event.before, event.after]) {
                if (state !== null) assert.deepEqual(Object.keys(state).sort(), SNAPSHOT_KEYS);
            }
            assert.deepEqual(event.payload, {});
        }
        const audits = await app.repos.auditLogRepository.search({ page: 1, limit: 10, visibility: { kind: "all" } });
        assert.equal(audits.total, 3);
        for (const { entry } of audits.items) {
            assert.equal(entry.entity, "contact");
            assert.equal(entry.groupId, null);
            for (const state of [entry.before as Body | null, entry.after as Body | null]) {
                if (state !== null) assert.deepEqual(Object.keys(state).sort(), SNAPSHOT_KEYS);
            }
        }
        assert.doesNotMatch(JSON.stringify([events, audits.items.map((item) => item.entry.toProps())]), /secreto/);
    });
});

void test("R12: contactSnapshot ignora el correo aunque exista", () => {
    const contact = Contact.create({
        id: crypto.randomUUID(),
        ownerUserId: crypto.randomUUID(),
        name: "Ana",
        email: "ana@example.com",
    });
    assert.deepEqual(Object.keys(contactSnapshot(contact)).sort(), SNAPSHOT_KEYS);
});

void test("R12: otro usuario autenticado y el administrador global no ven eventos ni bitacora de contactos ajenos", async () => {
    await withContactWorld(async (world, app) => {
        const id = String((await world.contact(world.ana, { name: "Privado" })).id);
        await world.archive(world.ana, id);

        assert.equal((await app.call("GET", EVENTS, world.ana)).body.total, 2);
        for (const who of [world.beto, world.lectorGlobal, world.admin]) {
            const reply = await app.call("GET", EVENTS, who);
            assert.equal(reply.status, 200);
            assert.equal(reply.body.total, 0);
            const byId = await app.call("GET", `/api/v1/eventos?agregadoId=${id}`, who);
            assert.equal(byId.body.total, 0);
        }
        for (const query of ["entidad=contact", "accion=contact.created", `entidadId=${id}`]) {
            const viaHttp = await app.call("GET", `/api/v1/audit-logs?${query}`, world.admin);
            assert.equal(viaHttp.status, 200);
            assert.equal(viaHttp.body.total, 0, query);
        }
    });
});

void test("R12: el evento es la ultima escritura: un fallo del sink revierte la operacion y no deja evento", async () => {
    let failing = false;
    await withContactWorld(
        async (world, app) => {
            const original = console.error;
            console.error = () => undefined;
            try {
                failing = false;
                const id = String((await world.contact(world.ana, { name: "Ana" })).id);
                const eventsBefore = (await app.repos.eventRepository.readAfter(0, 10)).length;
                failing = true;
                assert.equal((await world.create(world.ana, { name: "Nuevo" })).status, 500);
                assert.equal((await world.patch(world.ana, id, { name: "Cambio" })).status, 500);
                assert.equal((await world.archive(world.ana, id)).status, 500);
                assert.equal((await world.remove(world.ana, id)).status, 500);
                failing = false;

                const list = await world.list(world.ana);
                assert.equal(list.body.total, 1);
                const stored = await world.get(world.ana, id);
                assert.equal(stored.body.name, "Ana");
                assert.equal(stored.body.archived, false);
                assert.equal((await app.repos.eventRepository.readAfter(0, 10)).length, eventsBefore);
            } finally {
                console.error = original;
            }
        },
        {
            eventSinks: [{ onRecorded: () => (failing ? Promise.reject(new Error("sink roto")) : Promise.resolve()) }],
        },
    );
});
