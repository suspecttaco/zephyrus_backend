import { test } from "node:test";
import assert from "node:assert/strict";
import { installmentPurchaseSnapshot } from "../src/application/event-snapshots.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { rows } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { withInstallmentWorld } from "./support/installment-http.js";

const EVENTS = "/api/v1/eventos?agregado=installment_purchase";
const SNAPSHOT_KEYS = Object.keys(
    installmentPurchaseSnapshot(
        InstallmentPurchase.create({
            id: crypto.randomUUID(),
            accountId: crypto.randomUUID(),
            description: "x",
            totalAmountInCents: 100,
            totalInstallments: 1,
            monthlyPaymentInCents: 100,
        }),
    ),
).sort();

void test("R12: alta, primer cargo y adelanto emiten sus eventos con actor dueno y groupId nulo, visibles en /eventos", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const created = await world.purchase(card.id);
        const id = String(created.id);
        await world.advance(world.ana, id, { count: 2 });

        const reply = await app.call("GET", EVENTS, world.ana);
        assert.equal(reply.status, 200);
        const events = rows(reply.body).reverse();
        assert.deepEqual(
            events.map((event) => event.type),
            [
                DomainEventType.INSTALLMENT_PURCHASE_CREATED,
                DomainEventType.INSTALLMENT_PURCHASE_CHARGED,
                DomainEventType.INSTALLMENT_PURCHASE_ADVANCED,
            ],
        );
        for (const event of events) {
            assert.equal(event.aggregate, "installment_purchase");
            assert.equal(event.aggregateId, id);
            assert.equal(event.actorId, world.ana.user.id);
            assert.equal(event.groupId, null);
        }
        assert.deepEqual(events[0].payload, { accountId: card.id });
        assert.deepEqual(events[1].payload, { accountId: card.id, installmentNumber: 1, automatic: true });
        assert.deepEqual(events[2].payload, { accountId: card.id, count: 2, amountInCents: 2_000 });
    });
});

void test("R12: otro usuario autenticado no ve los eventos del dueno; el administrador global tampoco los ve (son datos personales)", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        await world.purchase(card.id);
        for (const who of [world.beto, world.lector]) {
            const reply = await app.call("GET", EVENTS, who);
            assert.equal(reply.status, 200);
            assert.equal(reply.body.total, 0);
        }
        const asAdmin = await app.call("GET", EVENTS, world.admin);
        assert.equal(asAdmin.body.total, 0);
        assert.equal(
            (await app.call("GET", "/api/v1/audit-logs?accion=installment_purchase.charged", world.ana)).status,
            403,
        );
        assert.equal(
            (await app.call("GET", "/api/v1/audit-logs?accion=installment_purchase.charged", world.beto)).status,
            403,
        );
    });
});

void test("R12: /audit-logs registra cargo y adelanto con instantanea before y after limitada a la lista blanca", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const other = await world.card();
        await world.purchase(other.id);
        const id = String((await world.purchase(card.id)).id);
        await world.advance(world.ana, id, { count: 1 });

        // Lectura interna (visibility all): el administrador no ve estas entradas por HTTP.
        const charged = await app.repos.auditLogRepository.search({
            page: 1,
            limit: 10,
            action: DomainEventType.INSTALLMENT_PURCHASE_CHARGED,
            visibility: { kind: "all" },
        });
        const entry = charged.items.find((item) => item.entry.entityId === id)?.entry;
        assert.ok(entry);
        assert.equal(entry.entity, "installment_purchase");
        assert.equal(entry.entityId, id);
        assert.equal(entry.actorId, world.ana.user.id);
        assert.equal(entry.groupId, null);
        const before = entry.before as Body;
        const after = entry.after as Body;
        assert.deepEqual(Object.keys(before).sort(), SNAPSHOT_KEYS);
        assert.deepEqual(Object.keys(after).sort(), SNAPSHOT_KEYS);
        assert.deepEqual([before.paidInstallments, after.paidInstallments], [0, 1]);
        assert.equal(before.accountId, card.id);
        assert.doesNotMatch(JSON.stringify(entry.toProps()), new RegExp(other.id));

        const advanced = await app.repos.auditLogRepository.search({
            page: 1,
            limit: 10,
            action: DomainEventType.INSTALLMENT_PURCHASE_ADVANCED,
            visibility: { kind: "all" },
        });
        assert.equal(advanced.total, 1);
        for (const query of ["accion=installment_purchase.charged", "entidad=installment_purchase"]) {
            const viaHttp = await app.call("GET", `/api/v1/audit-logs?${query}`, world.admin);
            assert.equal(viaHttp.status, 200);
            assert.equal(viaHttp.body.total, 0);
        }
    });
});

void test("R3: el evento es la ultima escritura: un fallo del sink revierte el alta y su primer cargo", async () => {
    await withInstallmentWorld(
        async (world, app) => {
            const card = await world.card();
            const original = console.error;
            console.error = () => undefined;
            try {
                assert.equal((await world.create(world.ana, card.id)).status, 500);
            } finally {
                console.error = original;
            }
            assert.deepEqual(rows((await world.list(world.ana, card.id)).body), []);
            assert.deepEqual(await world.movements(world.ana, card.id), []);
            assert.equal((await world.account(world.ana, card.id)).body.balanceInCents, 0);
            assert.deepEqual(await app.repos.eventRepository.readAfter(0, 10), []);
        },
        { eventSinks: [{ onRecorded: () => Promise.reject(new Error("sink roto")) }] },
    );
});
