import { test } from "node:test";
import assert from "node:assert/strict";
import { ChangeInstallmentPostingDate } from "../src/application/use-cases/installment-purchases/change-installment-posting-date.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { AccountType } from "../src/domain/enums.js";
import type { Body } from "./support/entities-support.js";
import { OWNER_ID, ctx, installmentWorld } from "./support/installment-world.js";
import { civil } from "./support/reschedule-world.js";
import { withPostingDateWorld } from "./support/posting-date-http.js";

const day = (date: Date): string => date.toISOString().slice(0, 10);

void test("R1, R4, R5, R14: la correccion persiste calendario, reserva, evento y auditoria con los movimientos deshechos", async () => {
    await withPostingDateWorld(async (w) => {
        const card = await w.cycleCard();
        const purchase = await w.at("2026-11-15", () => w.purchase(card.id));
        const id = String(purchase.id);
        await w.at("2026-11-18", () => w.chargeNext(id));
        await w.at("2026-12-18", () => w.chargeNext(id));
        const before = await w.charges(card.id);
        assert.equal(purchase.postedDate, null);

        const body = await w.changed(id, "2026-11-18");
        const after = await w.charges(card.id);
        assert.deepEqual(
            after.map((movement) => [movement.id, day(movement.date)]),
            [
                [before[0].id, "2026-11-18"],
                [before[1].id, "2026-12-18"],
            ],
        );
        assert.equal((body.purchase as Body).postedDate, "2026-11-18");
        assert.equal((body.purchase as Body).paidInstallments, 2);
        assert.equal((body.purchase as Body).nextChargeDate, "2027-01-18");
        assert.equal((await w.get(w.ana, id)).body.postedDate, "2026-11-18");
        assert.deepEqual(await w.money(card.id), [2_000, 4_000]);

        const recorded = (await w.events()).filter(
            (row) => row.event.type === DomainEventType.INSTALLMENT_PURCHASE_RESCHEDULED,
        );
        assert.equal(recorded.length, 1);
        const { event } = recorded[0];
        assert.equal(event.actorId, w.ana.user.id);
        assert.equal(event.before?.paidInstallments, 3);
        assert.equal(event.after?.paidInstallments, 2);
        assert.equal(event.before.postedDate, null);
        assert.equal(event.after.postedDate, "2026-11-18");
        assert.deepEqual(event.payload.removed, [
            { movementId: before[2].id, installmentNumber: 3, amountInCents: 1_000, date: "2026-12-18" },
        ]);
        const audit = await w.app.repos.auditLogRepository.search({
            page: 1,
            limit: 100,
            order: "asc",
            visibility: { kind: "all" },
        });
        assert.equal(
            audit.items.filter((row) => row.entry.action === DomainEventType.INSTALLMENT_PURCHASE_RESCHEDULED).length,
            1,
        );

        const events = (await w.events()).length;
        const repeated = await w.changed(id, "2026-11-18");
        assert.deepEqual(repeated.changes, { moved: [], removed: [], created: [] });
        assert.equal((await w.events()).length, events);
    });
});

void test("R6, R14: las mensualidades nuevas registran ademas el cargo", async () => {
    await withPostingDateWorld(async (w) => {
        const card = await w.cycleCard();
        const purchase = await w.at("2026-12-20", () => w.purchase(card.id));
        const before = (await w.events()).length;
        await w.changed(String(purchase.id), "2026-11-25");
        assert.deepEqual(
            (await w.events()).slice(before).map((row) => row.event.type),
            [DomainEventType.INSTALLMENT_PURCHASE_RESCHEDULED, DomainEventType.INSTALLMENT_PURCHASE_CHARGED],
        );
        assert.equal((await w.charges(card.id)).length, 2);
    });
});

void test("R10: deudas y cobros siguen al nuevo numero de cargadas sin tocar lo cobrado", async () => {
    await withPostingDateWorld(async (w) => {
        const card = await w.cycleCard();
        await w.card(w.ana, 1, AccountType.CASH);
        const contact = await w.app.call("POST", "/api/v1/contactos", w.ana, { name: "Eva" });
        const purchase = await w.at("2026-12-01", () => w.purchase(card.id));
        const id = String(purchase.id);
        const debt = await w.app.call("POST", "/api/v1/deudas-personales", w.ana, {
            contactId: contact.body.id,
            concept: "Laptop",
            amountInCents: 600,
            source: { type: "INSTALLMENT_PURCHASE", installmentPurchaseId: id },
        });
        assert.equal(debt.status, 201, JSON.stringify(debt.body));
        const path = `/api/v1/deudas-personales/${String(debt.body.id)}`;
        assert.equal((await w.app.call("POST", `${path}/cobros`, w.ana, { amountInCents: 100 })).status, 201);
        const collections = (await w.app.call("GET", `${path}/cobros`, w.ana)).body;
        const due = async () => {
            const current = (await w.app.call("GET", path, w.ana)).body;
            const numbers = (current.installments as { number: number; due: boolean }[])
                .filter((item) => item.due)
                .map((item) => item.number);
            return [numbers, current.collectedInCents];
        };
        assert.deepEqual(await due(), [[1], 100]);

        await w.changed(id, "2026-12-30");
        assert.deepEqual(await due(), [[], 100]);
        assert.deepEqual((await w.app.call("GET", `${path}/cobros`, w.ana)).body, collections);

        await w.changed(id, "2026-12-01");
        assert.deepEqual(await due(), [[1, 2], 100]);
    });
});

void test("R7: un fallo al registrar el evento revierte movimientos, cuenta y compra", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.create(ctx(OWNER_ID), card.id);
    const snapshot = await world.state(card.id);
    const failing = new ChangeInstallmentPostingDate(
        world.repos.installmentPurchaseRepository,
        world.repos.accountRepository,
        world.repos.movementRepository,
        world.repos.unitOfWork,
        { record: () => Promise.reject(new Error("boom")) },
        world.now,
    );
    await assert.rejects(
        failing.execute({ context: ctx(OWNER_ID), purchaseId: purchase.id, postedDate: civil("2026-12-30") }),
        /boom/,
    );
    assert.deepEqual(await world.state(card.id), snapshot);
    const stored = await world.repos.installmentPurchaseRepository.findById(purchase.id);
    assert.equal(stored?.postedDate, null);
    assert.deepEqual(stored.nextChargeDate, civil("2026-12-15"));
});
