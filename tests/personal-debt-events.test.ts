import { fixedTimeZoneResolver } from "../src/application/time-zone-resolver.js";
import { createChargeInstallment } from "../src/application/installment-charge-wiring.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { personalDebtSnapshot } from "../src/application/event-snapshots.js";
import { PersonalDebt } from "../src/domain/entities/personal-debt.js";
import { AccountType, PersonalDebtOrigin } from "../src/domain/enums.js";
import { rows } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { withDebtWorld } from "./support/personal-debt-http.js";

const EVENTS = "/api/v1/eventos?agregado=personal_debt&limit=100";
const SNAPSHOT_KEYS = [
    "accountId",
    "amountInCents",
    "collectedInCents",
    "contactId",
    "dueDate",
    "id",
    "installmentPurchaseId",
    "movementId",
    "origin",
    "status",
];

void test("R20: crear, cobrar parcial, liquidar y anular emiten un evento cada uno, con actor dueno y groupId nulo", async () => {
    await withDebtWorld(async (w, app) => {
        const cash = await w.account(w.ana, AccountType.CASH, 1_000);
        const contact = await w.contact(w.ana);
        const create = (concept: string, amountInCents: number) =>
            w.ok(
                w.create(w.ana, {
                    contactId: contact,
                    concept,
                    amountInCents,
                    source: { type: "CASH_LOAN", accountId: cash },
                }),
            );
        const first = await create("secreto-uno", 300);
        await w.ok(w.collect(w.ana, String(first.id), { amountInCents: 100 }));
        await w.ok(w.collect(w.ana, String(first.id), { amountInCents: 200 }));
        const second = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "secreto-dos",
                amountInCents: 50,
                source: { type: "NEW_EXPENSE", accountId: cash, spentInCents: 50, description: "g" },
            }),
        );
        await w.ok(w.cancel(w.ana, String(second.id)), 200);

        const events = rows((await app.call("GET", EVENTS, w.ana)).body).reverse();
        assert.deepEqual(
            events.filter((event) => String(event.type).startsWith("personal_debt.")).map((event) => event.type),
            [
                "personal_debt.created",
                "personal_debt.collected",
                "personal_debt.collected",
                "personal_debt.settled",
                "personal_debt.created",
                "personal_debt.cancelled",
            ],
        );
        for (const event of events) {
            assert.equal(event.aggregate, "personal_debt");
            assert.equal(event.actorId, w.ana.user.id);
            assert.equal(event.groupId, null);
        }
    });
});

void test("R20: las instantaneas llevan solo la lista blanca y el concepto nunca entra en eventos ni en la bitacora", async () => {
    await withDebtWorld(async (w, app) => {
        const cash = await w.account(w.ana, AccountType.CASH, 1_000);
        const contact = await w.contact(w.ana);
        const debt = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "confidencial-xyz",
                amountInCents: 100,
                source: { type: "CASH_LOAN", accountId: cash },
            }),
        );
        await w.ok(w.collect(w.ana, String(debt.id), { amountInCents: 100 }));

        const events = await app.repos.eventRepository.readAfter(0, 100);
        const debtEvents = events.filter(({ event }) => event.aggregate === "personal_debt");
        assert.equal(debtEvents.length, 3);
        for (const { event } of debtEvents) {
            for (const state of [event.before, event.after]) {
                if (state !== null) assert.deepEqual(Object.keys(state).sort(), SNAPSHOT_KEYS);
            }
        }
        const audits = await app.repos.auditLogRepository.search({ page: 1, limit: 50, visibility: { kind: "all" } });
        assert.doesNotMatch(
            JSON.stringify([
                debtEvents,
                audits.items.map((item) => item.entry.toProps()).filter((entry) => entry.entity === "personal_debt"),
            ]),
            /confidencial-xyz/,
        );
    });
});

void test("R20: personalDebtSnapshot ignora el concepto", () => {
    const id = crypto.randomUUID();
    const debt = PersonalDebt.create({
        id,
        creditorUserId: id,
        contactId: id,
        concept: "privado",
        amountInCents: 10,
        origin: PersonalDebtOrigin.MOVEMENT,
        movementId: id,
        creditorAccountId: id,
        date: new Date(),
    });
    assert.deepEqual(Object.keys(personalDebtSnapshot(debt)).sort(), SNAPSHOT_KEYS);
});

void test("R20: otro usuario y el administrador global no ven eventos de deudas ajenas", async () => {
    await withDebtWorld(async (w, app) => {
        const cash = await w.account(w.ana, AccountType.CASH, 1_000);
        const contact = await w.contact(w.ana);
        const debt = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "x",
                amountInCents: 100,
                source: { type: "CASH_LOAN", accountId: cash },
            }),
        );
        assert.equal((await app.call("GET", EVENTS, w.ana)).body.total, 1);
        for (const who of [w.beto, w.lectorGlobal, w.admin]) {
            assert.equal((await app.call("GET", EVENTS, who)).body.total, 0);
        }
        const audit = await app.call("GET", "/api/v1/bitacora?entidad=personal_debt", w.admin);
        assert.equal(audit.body.total, 0);
        assert.ok(debt.id);
    });
});

void test("R20: un fallo del sink revierte el cobro, la anulacion y el alta sin dejar eventos", async () => {
    let failing = false;
    await withDebtWorld(
        async (w, app) => {
            const original = console.error;
            console.error = () => undefined;
            try {
                const cash = await w.account(w.ana, AccountType.CASH, 1_000);
                const contact = await w.contact(w.ana);
                const body = {
                    contactId: contact,
                    concept: "p",
                    amountInCents: 300,
                    source: { type: "CASH_LOAN", accountId: cash },
                };
                const debt = await w.ok(w.create(w.ana, body));
                const before = (await app.repos.eventRepository.readAfter(0, 100)).length;
                failing = true;
                assert.equal((await w.create(w.ana, body)).status, 500);
                assert.equal((await w.collect(w.ana, String(debt.id), { amountInCents: 100 })).status, 500);
                failing = false;
                assert.equal((await w.get(w.ana, String(debt.id))).body.collectedInCents, 0);
                assert.equal(await w.balance(w.ana, cash), 700);
                assert.equal((await w.list(w.ana)).body.total, 1);
                assert.equal((await app.repos.eventRepository.readAfter(0, 100)).length, before);
            } finally {
                console.error = original;
            }
        },
        { eventSinks: [{ onRecorded: () => (failing ? Promise.reject(new Error("sink roto")) : Promise.resolve()) }] },
    );
});

void test("R20: el cargo de una compra a plazos con deuda emite installments_synced solo cuando hay cambio", async () => {
    await withDebtWorld(async (w, app) => {
        await w.account(w.ana, AccountType.CASH, 0);
        const card = await w.account(w.ana, AccountType.CREDIT);
        const contact = await w.contact(w.ana);
        const bought = await w.ok(
            w.call("POST", "/api/v1/compras-plazos", w.ana, {
                accountId: card,
                description: "L",
                totalAmountInCents: 3_000,
                totalInstallments: 10,
                monthlyPaymentInCents: 300,
            }),
        );
        await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "L",
                amountInCents: 1_000,
                source: { type: "INSTALLMENT_PURCHASE", installmentPurchaseId: bought.id },
            }),
        );
        const types = async () =>
            (await app.repos.eventRepository.readAfter(0, 200)).map(({ event }) => event.type as string);
        assert.equal((await types()).filter((type) => type === "personal_debt.installments_synced").length, 0);
        const { repos } = app;
        const charge = createChargeInstallment({
            zones: fixedTimeZoneResolver(),
            purchases: repos.installmentPurchaseRepository,
            movements: repos.movementRepository,
            accounts: repos.accountRepository,
            events: repos.eventRepository,
            auditLogs: repos.auditLogRepository,
            unitOfWork: repos.unitOfWork,
            debts: repos.personalDebtRepository,
        });
        const due = new Date(`${String(bought.nextChargeDate)}T18:00:00Z`);
        await charge.execute({ purchaseId: String(bought.id), installmentNumber: 2, now: due });
        assert.equal((await types()).filter((type) => type === "personal_debt.installments_synced").length, 1);
        const state: Body = (await w.list(w.ana)).body;
        assert.equal(state.total, 1);
    });
});
