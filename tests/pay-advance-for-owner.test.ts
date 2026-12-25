import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { MovementType, UserRole } from "../src/domain/enums.js";
import { BusinessConflictError, InvalidInstallmentPurchaseError, NotFoundError } from "../src/domain/errors.js";
import { GLOBAL_ADMIN_ID, OWNER_ID, STRANGER_ID, around, ctx, installmentWorld } from "./support/installment-world.js";

void test("R5: el dueno paga la mensualidad y recibe la compra actualizada con el movimiento EXPENSE", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.seedPurchase(card.id, { totalInstallments: 3, monthlyPaymentInCents: 2_000 });
    const result = await world.pay(ctx(OWNER_ID), purchase.id);
    assert.equal(result.purchase.paidInstallments, 1);
    assert.equal(result.purchase.remainingInstallments, 2);
    assert.equal(result.purchase.remainingDebt.amountInCents, 4_000);
    assert.equal(result.movement.type, MovementType.EXPENSE);
    assert.equal(result.movement.amount.amountInCents, 2_000);
    assert.equal(result.movement.installmentPurchaseId, purchase.id);
    assert.equal((await world.repos.accountRepository.findById(card.id))?.currentBalance.amountInCents, 2_000);
    const [{ event }] = await world.events();
    assert.equal(event.type, DomainEventType.INSTALLMENT_PURCHASE_PAID);
    assert.equal(event.actorId, OWNER_ID);
    assert.equal(event.groupId, null);
    assert.deepEqual(event.payload, { accountId: card.id });
});

void test("R6: el dueno adelanta mensualidades y el movimiento cuesta count por la mensualidad", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.seedPurchase(card.id, { totalInstallments: 6, monthlyPaymentInCents: 1_000 });
    const result = await world.advance(ctx(OWNER_ID), purchase.id, 4);
    assert.equal(result.purchase.advancedInstallments, 4);
    assert.equal(result.purchase.remainingInstallments, 2);
    assert.equal(result.movement.amount.amountInCents, 4_000);
    assert.equal(result.movement.description, "Adelanto de 4 mensualidades: Laptop");
    const [{ event }] = await world.events();
    assert.equal(event.type, DomainEventType.INSTALLMENT_PURCHASE_ADVANCED);
    assert.deepEqual(event.payload, { accountId: card.id, count: 4, amountInCents: 4_000 });
    const liquidated = await world.advance(ctx(OWNER_ID), purchase.id, 2);
    assert.equal(liquidated.purchase.isActive, false);
    assert.equal(liquidated.movement.description, "Adelanto de 2 mensualidades: Laptop");

    const single = await world.seedPurchase(card.id, { totalInstallments: 3, monthlyPaymentInCents: 1_000 });
    const one = await world.advance(ctx(OWNER_ID), single.id, 1);
    assert.equal(one.movement.description, "Adelanto de 1 mensualidad: Laptop");
});

void test("R9: ajeno, administrador global, inexistente y mal formado reciben NotFoundError sin escrituras ni bloqueos", async () => {
    const locks: string[] = [];
    const world = await installmentWorld({
        purchases: (inner) =>
            around(inner, {
                findByIdForUpdate: (target, id) => {
                    locks.push("purchase");
                    return target.findByIdForUpdate(id);
                },
            }),
        accounts: (inner) =>
            around(inner, {
                findForUpdate: (target, ids) => {
                    locks.push("account");
                    return target.findForUpdate(ids);
                },
            }),
    });
    const card = await world.account(OWNER_ID);
    const purchase = await world.seedPurchase(card.id);
    const before = await world.state(card.id);
    const actors = [ctx(STRANGER_ID), ctx(GLOBAL_ADMIN_ID, UserRole.HOUSEHOLD_ADMIN)];
    for (const actor of actors) {
        await assert.rejects(world.pay(actor, purchase.id), NotFoundError);
        await assert.rejects(world.advance(actor, purchase.id, 1), NotFoundError);
    }
    for (const id of [world.newId(), "no-es-uuid"]) {
        await assert.rejects(world.pay(ctx(OWNER_ID), id), NotFoundError);
        await assert.rejects(world.advance(ctx(OWNER_ID), id, 1), NotFoundError);
    }
    assert.deepEqual(locks, []);
    assert.deepEqual(await world.state(card.id), before);
});

void test("R5, R10: la delegacion bloquea primero la compra y despues la cuenta", async () => {
    const order: string[] = [];
    const world = await installmentWorld({
        purchases: (inner) =>
            around(inner, {
                findByIdForUpdate: (target, id) => {
                    order.push("purchase");
                    return target.findByIdForUpdate(id);
                },
            }),
        accounts: (inner) =>
            around(inner, {
                findForUpdate: (target, ids) => {
                    order.push("account");
                    return target.findForUpdate(ids);
                },
            }),
    });
    const card = await world.account(OWNER_ID);
    const purchase = await world.seedPurchase(card.id);
    await world.pay(ctx(OWNER_ID), purchase.id);
    await world.advance(ctx(OWNER_ID), purchase.id, 1);
    assert.deepEqual(order, ["purchase", "account", "purchase", "account"]);
});

void test("R6, R7: count mayor que los pendientes, cero o decimal responden 409 con todo intacto", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.seedPurchase(card.id, { totalInstallments: 3 });
    await world.pay(ctx(OWNER_ID), purchase.id);
    const before = await world.state(card.id);
    for (const count of [3, 0, 1.5]) {
        await assert.rejects(world.advance(ctx(OWNER_ID), purchase.id, count), InvalidInstallmentPurchaseError);
    }
    assert.deepEqual(await world.state(card.id), before);
});

void test("R7: compra cancelada o liquidada rechaza pagar y adelantar con repositorios intactos", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const cancelled = await world.seedPurchase(card.id);
    await world.cancel(ctx(OWNER_ID), cancelled.id);
    const settled = await world.seedPurchase(card.id, { totalInstallments: 1 });
    await world.pay(ctx(OWNER_ID), settled.id);
    const before = await world.state(card.id);
    for (const id of [cancelled.id, settled.id]) {
        await assert.rejects(world.pay(ctx(OWNER_ID), id), InvalidInstallmentPurchaseError);
        await assert.rejects(world.advance(ctx(OWNER_ID), id, 1), InvalidInstallmentPurchaseError);
    }
    assert.deepEqual(await world.state(card.id), before);
});

void test("R7, R11: el segundo pagar del ciclo responde conflicto y deja todo intacto; adelantar no se rechaza por limite", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID, undefined, 18_000);
    const purchase = await world.seedPurchase(card.id, { totalInstallments: 6, monthlyPaymentInCents: 3_000 });
    await world.pay(ctx(OWNER_ID), purchase.id);
    const before = await world.state(card.id);
    await assert.rejects(world.pay(ctx(OWNER_ID), purchase.id), BusinessConflictError);
    assert.deepEqual(await world.state(card.id), before);

    const advanced = await world.advance(ctx(OWNER_ID), purchase.id, 2);
    assert.equal(advanced.movement.amount.amountInCents, 6_000);
    const stored = await world.repos.accountRepository.findById(card.id);
    assert.deepEqual([stored?.currentBalance.amountInCents, stored?.installmentReserved.amountInCents], [9_000, 9_000]);
});

void test("R11: tras pasar el corte el reloj permite pagar de nuevo la mensualidad del siguiente ciclo", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.seedPurchase(card.id);
    await world.pay(ctx(OWNER_ID), purchase.id);
    await assert.rejects(world.pay(ctx(OWNER_ID), purchase.id), BusinessConflictError);
    world.setNow(new Date("2027-01-16T18:00:00Z"));
    const second = await world.pay(ctx(OWNER_ID), purchase.id);
    assert.equal(second.purchase.paidInstallments, 2);
    assert.equal(second.movement.installmentNumber, 2);
});

void test("R10: si falla movements.save, accounts.save, purchases.save o el evento se revierte todo con el error original", async () => {
    const scenarios: Record<string, Parameters<typeof installmentWorld>[0]> = {
        movimiento: {
            movements: (inner) => around(inner, { save: () => Promise.reject(new Error("falla movimiento")) }),
        },
        cuenta: {
            accounts: (inner) => around(inner, { save: () => Promise.reject(new Error("falla cuenta")) }),
        },
        compra: {
            purchases: (inner) =>
                around(inner, {
                    save: (target, saved) =>
                        saved.paidInstallments + saved.advancedInstallments > 0
                            ? Promise.reject(new Error("falla compra"))
                            : target.save(saved),
                }),
        },
        evento: { events: (inner) => around(inner, { append: () => Promise.reject(new Error("falla evento")) }) },
    };
    for (const [name, wraps] of Object.entries(scenarios)) {
        const world = await installmentWorld(wraps);
        const card = await world.account(OWNER_ID);
        const purchase = await world.seedPurchase(card.id);
        const before = await world.state(card.id);
        const expected = new RegExp(`falla ${name}`);
        await assert.rejects(world.pay(ctx(OWNER_ID), purchase.id), expected, name);
        assert.deepEqual(await world.state(card.id), before, `pagar: ${name}`);
        await assert.rejects(world.advance(ctx(OWNER_ID), purchase.id, 2), expected, name);
        assert.deepEqual(await world.state(card.id), before, `adelantar: ${name}`);
    }
});

void test("R2, R11: el adelanto por monto crea el EXPENSE del adelanto por monto, ajusta reserva y emite el evento ampliado", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.seedPurchase(card.id, { totalInstallments: 10, monthlyPaymentInCents: 300 });
    const result = await world.advance(ctx(OWNER_ID), purchase.id, { amountInCents: 2_600 });
    assert.deepEqual(
        [result.movement.amount.amountInCents, result.movement.description, result.movement.installmentNumber],
        [2_600, "Adelanto por monto: Laptop", null],
    );
    assert.deepEqual(
        [
            result.purchase.advancedInstallments,
            result.purchase.partialPaidInCents,
            result.purchase.remainingDebt.amountInCents,
        ],
        [8, 200, 400],
    );
    const stored = await world.repos.accountRepository.findById(card.id);
    assert.deepEqual([stored?.currentBalance.amountInCents, stored?.installmentReserved.amountInCents], [2_600, 400]);
    const [{ event }] = await world.events();
    assert.equal(event.type, DomainEventType.INSTALLMENT_PURCHASE_ADVANCED);
    assert.deepEqual(event.payload, { accountId: card.id, count: 8, amountInCents: 2_600, partialPaidInCents: 200 });
    assert.equal(event.before?.partialPaidInCents, 0);
    assert.equal(event.after?.partialPaidInCents, 200);
});

void test("R3: un monto sobre el maximo o una compra ajena no escribe nada", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.seedPurchase(card.id, { totalInstallments: 10, monthlyPaymentInCents: 300 });
    const before = await world.state(card.id);
    await assert.rejects(
        world.advance(ctx(OWNER_ID), purchase.id, { amountInCents: 2_701 }),
        InvalidInstallmentPurchaseError,
    );
    await assert.rejects(world.advance(ctx(STRANGER_ID), purchase.id, { amountInCents: 100 }), NotFoundError);
    assert.deepEqual(await world.state(card.id), before);
});

void test("R5: pagar la ultima mensualidad con abono cobra m - p y liquida", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.seedPurchase(card.id, { totalInstallments: 2, monthlyPaymentInCents: 300 });
    await world.advance(ctx(OWNER_ID), purchase.id, { amountInCents: 200 });
    const first = await world.pay(ctx(OWNER_ID), purchase.id);
    assert.equal(first.movement.amount.amountInCents, 300);
    world.setNow(new Date("2027-01-16T18:00:00Z"));
    const last = await world.pay(ctx(OWNER_ID), purchase.id);
    assert.equal(last.movement.amount.amountInCents, 100);
    assert.deepEqual([last.purchase.status, last.purchase.partialPaidInCents], ["SETTLED", 0]);
    const stored = await world.repos.accountRepository.findById(card.id);
    assert.deepEqual([stored?.currentBalance.amountInCents, stored?.installmentReserved.amountInCents], [600, 0]);
});
