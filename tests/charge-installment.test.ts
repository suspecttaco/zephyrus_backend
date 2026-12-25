import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, MovementType, PurchaseCycle } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import { OWNER_ID, around, ctx, installmentWorld } from "./support/installment-world.js";

const at = (iso: string): Date => new Date(iso);

async function cardAndPurchase(world: Awaited<ReturnType<typeof installmentWorld>>, total = 6) {
    const card = await world.account(OWNER_ID);
    const purchase = await world.create(ctx(OWNER_ID), card.id, {
        totalAmountInCents: total * 1_000,
        totalInstallments: total,
        monthlyPaymentInCents: 1_000,
    });
    return { card, purchase };
}

void test("R6: el cargo del corte crea el movimiento con la fecha civil del corte, mueve reserva a saldo y emite el evento", async () => {
    const world = await installmentWorld();
    const { card, purchase } = await cardAndPurchase(world);
    assert.deepEqual(purchase.nextChargeDate, { year: 2026, month: 12, day: 15 });

    const result = await world.charge(purchase.id, 1, at("2026-12-15T20:00:00Z"));
    assert.deepEqual(result, { charged: 1 });

    const [movement] = await world.repos.movementRepository.findByAccount(card.id);
    assert.equal(movement.type, MovementType.EXPENSE);
    assert.equal(movement.amount.amountInCents, 1_000);
    assert.equal(movement.description, "Cargo de mensualidad 1/6: Laptop");
    assert.equal(movement.installmentNumber, 1);
    assert.equal(movement.installmentPurchaseId, purchase.id);
    assert.equal(movement.date.toISOString(), "2026-12-15T06:00:00.000Z");

    const stored = await world.repos.accountRepository.findById(card.id);
    assert.deepEqual([stored?.currentBalance.amountInCents, stored?.installmentReserved.amountInCents], [1_000, 5_000]);
    const updated = await world.repos.installmentPurchaseRepository.findById(purchase.id);
    assert.equal(updated?.paidInstallments, 1);
    assert.ok(updated);
    assert.deepEqual(updated.nextChargeDate, { year: 2027, month: 1, day: 15 });

    const charged = (await world.events()).filter(
        (row) => row.event.type === DomainEventType.INSTALLMENT_PURCHASE_CHARGED,
    );
    assert.equal(charged.length, 1);
    assert.equal(charged[0].event.actorId, OWNER_ID);
    assert.deepEqual(charged[0].event.payload, { accountId: card.id, installmentNumber: 1, automatic: true });
    assert.equal(charged[0].event.before?.paidInstallments, 0);
    assert.equal(charged[0].event.after?.paidInstallments, 1);
});

void test("R6: antes de la fecha de cargo no hace nada", async () => {
    const world = await installmentWorld();
    const { card, purchase } = await cardAndPurchase(world);
    assert.deepEqual(await world.charge(purchase.id, 1, at("2026-12-14T20:00:00Z")), { charged: 0 });
    assert.equal((await world.repos.movementRepository.findByAccount(card.id)).length, 0);
    assert.equal((await world.repos.accountRepository.findById(card.id))?.installmentReserved.amountInCents, 6_000);
});

void test("R6: un cargo atrasado de tres meses se procesa en orden, una mensualidad por mes con su propia fecha", async () => {
    const world = await installmentWorld();
    const { card, purchase } = await cardAndPurchase(world);
    assert.deepEqual(await world.charge(purchase.id, 1, at("2027-03-01T18:00:00Z")), { charged: 3 });

    const movements = (await world.repos.movementRepository.findByAccount(card.id)).sort(
        (a, b) => (a.installmentNumber ?? 0) - (b.installmentNumber ?? 0),
    );
    assert.deepEqual(
        movements.map((movement) => movement.description),
        [1, 2, 3].map((number) => `Cargo de mensualidad ${String(number)}/6: Laptop`),
    );
    assert.deepEqual(
        movements.map((movement) => [movement.installmentNumber, movement.date.toISOString()]),
        [
            [1, "2026-12-15T06:00:00.000Z"],
            [2, "2027-01-15T06:00:00.000Z"],
            [3, "2027-02-15T06:00:00.000Z"],
        ],
    );
    const updated = await world.repos.installmentPurchaseRepository.findById(purchase.id);
    assert.deepEqual([updated?.paidInstallments, updated?.nextChargeDate], [3, { year: 2027, month: 3, day: 15 }]);
    const events = (await world.events()).filter(
        (row) => row.event.type === DomainEventType.INSTALLMENT_PURCHASE_CHARGED,
    );
    assert.deepEqual(
        events.map((row) => row.event.payload.installmentNumber),
        [1, 2, 3],
    );
});

void test("R6: ejecutar dos veces el mismo job o con un numero que ya no corresponde no carga otra vez", async () => {
    const world = await installmentWorld();
    const { card, purchase } = await cardAndPurchase(world);
    const now = at("2026-12-16T18:00:00Z");
    assert.deepEqual(await world.charge(purchase.id, 1, now), { charged: 1 });
    assert.deepEqual(await world.charge(purchase.id, 1, now), { charged: 0 });
    assert.deepEqual(await world.charge(purchase.id, 5, now), { charged: 0 });
    assert.equal((await world.repos.movementRepository.findByAccount(card.id)).length, 1);
    assert.equal((await world.repos.accountRepository.findById(card.id))?.currentBalance.amountInCents, 1_000);
});

void test("R6: compra cancelada, liquidada, inexistente o con la tarjeta eliminada terminan sin efecto", async () => {
    const world = await installmentWorld();
    const { card, purchase } = await cardAndPurchase(world);
    await world.cancel(ctx(OWNER_ID), purchase.id);
    const now = at("2027-03-01T18:00:00Z");
    const before = await world.state(card.id);
    assert.deepEqual(await world.charge(purchase.id, 1, now), { charged: 0 });
    assert.deepEqual(await world.charge(world.newId(), 1, now), { charged: 0 });
    assert.deepEqual(await world.state(card.id), before);

    const other = await cardAndPurchase(world, 2);
    await world.advance(ctx(OWNER_ID), other.purchase.id, 2);
    assert.deepEqual(await world.charge(other.purchase.id, 1, now), { charged: 0 });

    const orphaned = await installmentWorld({
        accounts: (inner) => around(inner, { findForUpdate: () => Promise.resolve([]) }),
    });
    const lone = await orphaned.account(OWNER_ID);
    const seeded = await orphaned.seedPurchase(lone.id);
    assert.deepEqual(await orphaned.charge(seeded.id, 1, now), { charged: 0 });
});

void test("R6, R12: el ultimo cargo liquida la compra: SETTLED, sin fecha y reserva en cero", async () => {
    const world = await installmentWorld();
    const { card, purchase } = await cardAndPurchase(world, 2);
    assert.deepEqual(await world.charge(purchase.id, 1, at("2027-02-20T18:00:00Z")), { charged: 2 });
    const updated = await world.repos.installmentPurchaseRepository.findById(purchase.id);
    assert.deepEqual([updated?.status, updated?.isActive, updated?.nextChargeDate], ["SETTLED", false, null]);
    const stored = await world.repos.accountRepository.findById(card.id);
    assert.deepEqual([stored?.currentBalance.amountInCents, stored?.installmentReserved.amountInCents], [2_000, 0]);
    assert.deepEqual(await world.charge(purchase.id, 3, at("2027-06-01T18:00:00Z")), { charged: 0 });
});

void test("R6, R24: con CLOSING y compra el dia del corte el cargo cae ese mismo dia", async () => {
    const world = await installmentWorld();
    world.setNow(at("2026-12-15T18:00:00Z"));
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
    const purchase = await world.create(ctx(OWNER_ID), closing.id);
    assert.deepEqual(purchase.nextChargeDate, { year: 2026, month: 12, day: 15 });
    assert.deepEqual(await world.charge(purchase.id, 1, at("2026-12-15T20:00:00Z")), { charged: 1 });
    const [movement] = await world.repos.movementRepository.findByAccount(closing.id);
    assert.equal(movement.date.toISOString(), "2026-12-15T06:00:00.000Z");
});

void test("R6: el cargo nunca falla por limite aunque la tarjeta ya exceda el limite con su reserva", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID, AccountType.CREDIT, 5_000);
    const purchase = await world.seedPurchase(card.id, { totalInstallments: 2, monthlyPaymentInCents: 1_000 });
    await world.repos.accountRepository.save(
        Account.restore({
            id: card.id,
            userId: OWNER_ID,
            name: card.name,
            type: AccountType.CREDIT,
            balance: Money.fromCents(4_900),
            creditLimit: Money.fromCents(5_000),
            cutOffDay: 15,
            installmentReserved: Money.fromCents(2_000),
            createdAt: card.createdAt,
        }),
    );
    assert.deepEqual(await world.charge(purchase.id, 1, at("2027-02-20T18:00:00Z")), { charged: 2 });
    const stored = await world.repos.accountRepository.findById(card.id);
    assert.equal(stored?.currentBalance.amountInCents, 6_900);
});

void test("R6: si falla una escritura o el evento se revierte todo y el reintento carga una sola vez", async () => {
    let failing = true;
    const world = await installmentWorld({
        events: (inner) =>
            around(inner, {
                append: (target, event) =>
                    failing && event.type === DomainEventType.INSTALLMENT_PURCHASE_CHARGED
                        ? Promise.reject(new Error("falla evento"))
                        : target.append(event),
            }),
    });
    const { card, purchase } = await cardAndPurchase(world);
    const now = at("2026-12-16T18:00:00Z");
    const before = await world.state(card.id);
    await assert.rejects(world.charge(purchase.id, 1, now), /falla evento/);
    assert.deepEqual(await world.state(card.id), before);
    assert.equal((await world.repos.accountRepository.findById(card.id))?.installmentReserved.amountInCents, 6_000);

    failing = false;
    assert.deepEqual(await world.charge(purchase.id, 1, now), { charged: 1 });
    assert.equal((await world.repos.movementRepository.findByAccount(card.id)).length, 1);
});

void test("R5, R6: 3000/10 con adelanto de 2600 carga 300 y despues 100, liquida y deja reserva 0", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.create(ctx(OWNER_ID), card.id, {
        totalAmountInCents: 3_000,
        totalInstallments: 10,
        monthlyPaymentInCents: 300,
    });
    await world.advance(ctx(OWNER_ID), purchase.id, { amountInCents: 2_600 });

    assert.deepEqual(await world.charge(purchase.id, 1, at("2026-12-15T20:00:00Z")), { charged: 1 });
    assert.deepEqual(await world.charge(purchase.id, 2, at("2027-01-15T20:00:00Z")), { charged: 1 });
    const charges = (await world.repos.movementRepository.findByAccount(card.id))
        .filter((movement) => movement.installmentNumber !== null)
        .sort((a, b) => (a.installmentNumber ?? 0) - (b.installmentNumber ?? 0));
    assert.deepEqual(
        charges.map((movement) => [movement.installmentNumber, movement.amount.amountInCents]),
        [
            [1, 300],
            [2, 100],
        ],
    );
    const updated = await world.repos.installmentPurchaseRepository.findById(purchase.id);
    assert.deepEqual([updated?.status, updated?.partialPaidInCents], ["SETTLED", 0]);
    const stored = await world.repos.accountRepository.findById(card.id);
    assert.deepEqual([stored?.currentBalance.amountInCents, stored?.installmentReserved.amountInCents], [3_000, 0]);
});

void test("R5: un cargo atrasado de dos meses con abono cobra 300 y luego 100 en un solo job", async () => {
    const world = await installmentWorld();
    const card = await world.account(OWNER_ID);
    const purchase = await world.create(ctx(OWNER_ID), card.id, {
        totalAmountInCents: 3_000,
        totalInstallments: 10,
        monthlyPaymentInCents: 300,
    });
    await world.advance(ctx(OWNER_ID), purchase.id, { amountInCents: 2_600 });
    assert.deepEqual(await world.charge(purchase.id, 1, at("2027-01-20T18:00:00Z")), { charged: 2 });
    const stored = await world.repos.accountRepository.findById(card.id);
    assert.deepEqual([stored?.currentBalance.amountInCents, stored?.installmentReserved.amountInCents], [3_000, 0]);
    const amounts = (await world.repos.movementRepository.findByAccount(card.id))
        .filter((movement) => movement.installmentNumber !== null)
        .sort((a, b) => (a.installmentNumber ?? 0) - (b.installmentNumber ?? 0))
        .map((movement) => movement.amount.amountInCents);
    assert.deepEqual(amounts, [300, 100]);
});

void test("N87: el trabajo de cargo de una compra borrada con su cuenta no hace nada", async () => {
    const world = await installmentWorld();
    const { card, purchase } = await cardAndPurchase(world);
    await world.repos.installmentPurchaseRepository.deleteByAccounts([card.id]);
    assert.deepEqual(await world.charge(purchase.id, 1, at("2026-12-15T20:00:00Z")), { charged: 0 });
    assert.deepEqual(await world.repos.movementRepository.findByAccount(card.id), []);
});
