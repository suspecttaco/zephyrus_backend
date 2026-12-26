import { test } from "node:test";
import assert from "node:assert/strict";
import { installmentPurchaseSnapshot } from "../src/application/event-snapshots.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, PurchaseCycle, UserRole } from "../src/domain/enums.js";
import { CreditLimitExceededError, UnprocessableEntityError } from "../src/domain/errors.js";
import { GLOBAL_ADMIN_ID, OWNER_ID, STRANGER_ID, around, ctx, installmentWorld } from "./support/installment-world.js";

void test("R1, R4, R12: el alta bloquea la cuenta, guarda la compra activa y emite el evento como ultima escritura", async () => {
    const calls: string[] = [];
    const world = await installmentWorld({
        accounts: (inner) =>
            around(inner, {
                findForUpdate: (target, ids) => {
                    calls.push("account.lock");
                    return target.findForUpdate(ids);
                },
            }),
        purchases: (inner) =>
            around(inner, {
                save: (target, saved) => {
                    calls.push("purchase.save");
                    return target.save(saved);
                },
            }),
        events: (inner) =>
            around(inner, {
                append: (target, event) => {
                    calls.push("event");
                    return target.append(event);
                },
            }),
    });
    const card = await world.account(OWNER_ID);
    const purchase = await world.create(ctx(OWNER_ID), card.id);
    assert.deepEqual(calls, ["account.lock", "purchase.save", "event", "event"]);
    assert.equal(purchase.isActive, true);
    assert.equal(purchase.paidInstallments, 1);
    assert.equal(purchase.advancedInstallments, 0);
    assert.equal(purchase.remainingDebt.amountInCents, 5_000);
    assert.equal((await world.repos.accountRepository.findById(card.id))?.currentBalance.amountInCents, 1_000);

    const [{ event }, { event: charged }] = await world.events();
    assert.equal(charged.type, DomainEventType.INSTALLMENT_PURCHASE_CHARGED);
    assert.deepEqual(charged.after, installmentPurchaseSnapshot(purchase));
    assert.equal(event.type, DomainEventType.INSTALLMENT_PURCHASE_CREATED);
    assert.equal(event.groupId, null);
    assert.equal(event.actorId, OWNER_ID);
    assert.equal(event.before, null);
    assert.equal(event.after?.paidInstallments, 0);
    assert.deepEqual(event.payload, { accountId: card.id });
});

void test("R3: cuenta ajena, inexistente y la del dueno vista por el administrador global dan la misma excepcion sin escrituras", async () => {
    const writes: string[] = [];
    const world = await installmentWorld({
        accounts: (inner) =>
            around(inner, {
                findForUpdate: (target, ids) => {
                    writes.push("lock");
                    return target.findForUpdate(ids);
                },
                save: (target, saved) => {
                    writes.push("account.save");
                    return target.save(saved);
                },
            }),
        purchases: (inner) =>
            around(inner, {
                save: (target, saved) => {
                    writes.push("purchase.save");
                    return target.save(saved);
                },
            }),
    });
    const foreign = await world.account(STRANGER_ID);
    const messages: string[] = [];
    for (const [actor, accountId] of [
        [ctx(OWNER_ID), foreign.id],
        [ctx(OWNER_ID), world.newId()],
        [ctx(GLOBAL_ADMIN_ID, UserRole.HOUSEHOLD_ADMIN), foreign.id],
    ] as const) {
        await assert.rejects(world.create(actor, accountId), (error: unknown) => {
            assert.ok(error instanceof UnprocessableEntityError);
            messages.push(error.message);
            return true;
        });
    }
    assert.deepEqual([...new Set(messages)], ["the account does not exist"]);
    assert.deepEqual(writes, []);
    assert.equal((await world.events()).length, 0);
    assert.deepEqual(await world.repos.installmentPurchaseRepository.findByAccount(foreign.id), []);
});

void test("R3: cuentas DEBIT y CASH propias responden 422 sin escrituras", async () => {
    const world = await installmentWorld();
    for (const type of [AccountType.DEBIT, AccountType.CASH]) {
        const account = await world.account(OWNER_ID, type);
        await assert.rejects(world.create(ctx(OWNER_ID), account.id), UnprocessableEntityError);
        assert.deepEqual(await world.repos.installmentPurchaseRepository.findByAccount(account.id), []);
    }
    assert.equal((await world.events()).length, 0);
});

void test("R3, R4: la cuenta borrada entre la lectura y el bloqueo responde 422 y no 404", async () => {
    const world = await installmentWorld({
        accounts: (inner) => around(inner, { findForUpdate: () => Promise.resolve([]) }),
    });
    const card = await world.account(OWNER_ID);
    await assert.rejects(world.create(ctx(OWNER_ID), card.id), UnprocessableEntityError);
    assert.deepEqual(await world.repos.installmentPurchaseRepository.findByAccount(card.id), []);
    assert.equal((await world.events()).length, 0);
});

void test("R4: si falla el guardado o el evento no queda compra ni evento y se propaga el error original", async () => {
    const failingSave = await installmentWorld({
        purchases: (inner) => around(inner, { save: () => Promise.reject(new Error("save falla")) }),
    });
    const cardA = await failingSave.account(OWNER_ID);
    await assert.rejects(failingSave.create(ctx(OWNER_ID), cardA.id), /save falla/);
    assert.deepEqual(await failingSave.repos.installmentPurchaseRepository.findByAccount(cardA.id), []);

    const failingEvent = await installmentWorld({
        events: (inner) => around(inner, { append: () => Promise.reject(new Error("evento falla")) }),
    });
    const cardB = await failingEvent.account(OWNER_ID);
    await assert.rejects(failingEvent.create(ctx(OWNER_ID), cardB.id), /evento falla/);
    assert.deepEqual(await failingEvent.repos.installmentPurchaseRepository.findByAccount(cardB.id), []);
});

void test("R3: el alta reserva mensualidad por plazos y carga la primera hoy, dejando la siguiente en la apertura", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.create(ctx(OWNER_ID), card.id, {
        totalAmountInCents: 1_000,
        totalInstallments: 3,
        monthlyPaymentInCents: 334,
    });
    const stored = await world.repos.accountRepository.findById(card.id);
    assert.deepEqual([stored?.installmentReserved.amountInCents, stored?.currentBalance.amountInCents], [668, 334]);
    const [movement] = await world.repos.movementRepository.findByAccount(card.id);
    assert.deepEqual(
        [movement.amount.amountInCents, movement.installmentNumber, movement.date.toISOString()],
        [334, 1, "2026-12-11T18:00:00.000Z"],
    );
    assert.equal(purchase.chargeDay, 15);
    assert.deepEqual(purchase.nextChargeDate, { year: 2026, month: 12, day: 15 });
});

void test("R5: si falla el movimiento o la cuenta al registrar no queda compra, reserva, movimiento ni evento", async () => {
    const failures: Parameters<typeof installmentWorld>[0][] = [
        { movements: (inner) => around(inner, { save: () => Promise.reject(new Error("falla escritura")) }) },
        { accounts: (inner) => around(inner, { save: () => Promise.reject(new Error("falla escritura")) }) },
    ];
    for (const wraps of failures) {
        const world = await installmentWorld(wraps);
        const card = await world.account(OWNER_ID);
        await assert.rejects(world.create(ctx(OWNER_ID), card.id), /falla escritura/);
        assert.deepEqual(await world.state(card.id), { purchases: [], balance: 0, movements: 0, events: 0 });
        assert.equal((await world.repos.accountRepository.findById(card.id))?.installmentReserved.amountInCents, 0);
    }
});

void test("R2: cabe exacto es alta; un centavo de mas lanza CreditLimitExceededError sin tocar cuenta, compras ni eventos", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID, AccountType.CREDIT, 6_000);
    await assert.rejects(
        world.create(ctx(OWNER_ID), card.id, { totalAmountInCents: 6_001, monthlyPaymentInCents: 1_001 }),
        CreditLimitExceededError,
    );
    assert.deepEqual(await world.state(card.id), { purchases: [], balance: 0, movements: 0, events: 0 });
    assert.equal((await world.repos.accountRepository.findById(card.id))?.installmentReserved.amountInCents, 0);

    await world.create(ctx(OWNER_ID), card.id);
    assert.equal((await world.repos.accountRepository.findById(card.id))?.availableCredit?.amountInCents, 0);
    await assert.rejects(
        world.create(ctx(OWNER_ID), card.id, {
            totalAmountInCents: 100,
            totalInstallments: 1,
            monthlyPaymentInCents: 100,
        }),
        CreditLimitExceededError,
    );
});

void test("R3: el dia del corte con NEXT la siguiente es un mes despues y con CLOSING el dia siguiente", async () => {
    const world = await installmentWorld();
    world.setNow(new Date("2026-12-15T18:00:00Z"));
    const next = await world.account(OWNER_ID);
    const closing = Account.create({
        id: world.newId(),
        userId: OWNER_ID,
        name: "Cierre",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
        cutOffDay: 15,
        cutOffDayPurchaseCycle: PurchaseCycle.CLOSING,
    });
    await world.repos.accountRepository.save(closing);
    assert.deepEqual((await world.create(ctx(OWNER_ID), next.id)).nextChargeDate, { year: 2027, month: 1, day: 15 });
    assert.deepEqual((await world.create(ctx(OWNER_ID), closing.id)).nextChargeDate, {
        year: 2026,
        month: 12,
        day: 16,
    });
});

void test("N93 R2, R17: el asiento pasado carga las vencidas fechadas y conserva la fecha de compra", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.create(ctx(OWNER_ID), card.id, {
        postedDate: { year: 2026, month: 11, day: 12 },
    });
    assert.equal(purchase.paidInstallments, 2);
    assert.deepEqual(purchase.nextChargeDate, { year: 2026, month: 12, day: 15 });
    assert.equal(purchase.startDate.toISOString(), world.now().toISOString());
    const dates = (await world.repos.movementRepository.findByInstallmentPurchase(purchase.id)).map((movement) =>
        movement.date.toISOString(),
    );
    assert.deepEqual(dates, ["2026-11-12T18:00:00.000Z", "2026-11-15T18:00:00.000Z"]);
    assert.equal(
        (await world.events()).filter((row) => row.event.type === DomainEventType.INSTALLMENT_PURCHASE_CHARGED).length,
        2,
    );
});

void test("N93 R2, R8: el asiento futuro no carga nada y una tarjeta sin corte lo rechaza sin escribir", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.create(ctx(OWNER_ID), card.id, { postedDate: { year: 2026, month: 12, day: 14 } });
    assert.equal(purchase.paidInstallments, 0);
    assert.deepEqual(purchase.nextChargeDate, { year: 2026, month: 12, day: 14 });
    assert.equal((await world.charge(purchase.id, 1, new Date("2026-12-13T18:00:00Z"))).charged, 0);
    assert.equal((await world.charge(purchase.id, 1, new Date("2026-12-14T18:00:00Z"))).charged, 1);

    const noCut = Account.create({
        id: "77777777-7777-4777-8777-777777777777",
        userId: OWNER_ID,
        name: "Sin corte",
        type: AccountType.CREDIT,
        creditLimitInCents: 100_000,
    });
    await world.repos.accountRepository.save(noCut);
    await assert.rejects(
        world.create(ctx(OWNER_ID), noCut.id, { postedDate: { year: 2026, month: 12, day: 11 } }),
        UnprocessableEntityError,
    );
    assert.deepEqual(await world.repos.installmentPurchaseRepository.findByAccount(noCut.id), []);
});
