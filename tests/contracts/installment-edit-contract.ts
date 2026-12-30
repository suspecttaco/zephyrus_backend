import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DomainEventBus } from "../../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import type { InstallmentEditRequest } from "../../src/application/installment-edit.js";
import { ArchiveScopedCategory } from "../../src/application/use-cases/categories/archive-scoped-category.js";
import { PersonalCategoryAccess } from "../../src/application/use-cases/categories/category-access.js";
import { ChangeInstallmentPostingDate } from "../../src/application/use-cases/installment-purchases/change-installment-posting-date.js";
import { CreateInstallmentPurchaseForOwner } from "../../src/application/use-cases/installment-purchases/create-installment-purchase-for-owner.js";
import { EditInstallmentPurchase } from "../../src/application/use-cases/installment-purchases/edit-installment-purchase.js";
import { RegisterCardPayment } from "../../src/application/use-cases/register-card-payment.js";
import { SyncDebtsForPurchase } from "../../src/application/use-cases/personal-debts/sync-debts-for-purchase.js";
import { Account } from "../../src/domain/entities/account.js";
import { Contact } from "../../src/domain/entities/contact.js";
import { PersonalDebt } from "../../src/domain/entities/personal-debt.js";
import { AccountType, MovementType, PersonalDebtOrigin } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import type { IEventRepository } from "../../src/domain/repositories/event-repository.js";
import { DEFAULT_RESOURCE_LIMITS } from "../../src/application/resource-limits.js";
import { User } from "../../src/domain/entities/user.js";
import { categoryResolver } from "../support/category-resolver.js";
import { erasureFor } from "../support/account-erasure-support.js";
import { OWNER_ID, around, ctx, installmentWorldOn } from "../support/installment-world.js";
import type { ContractRepositories } from "./repository-contract.js";

export interface InstallmentEditBackend {
    repos: ContractRepositories;
    dispose: () => Promise<void>;
}

const NOW = new Date("2026-12-11T18:00:00Z");
const LATER = { year: 2026, month: 12, day: 20 };
type Harness = Awaited<ReturnType<typeof harness>>;

const ownCategory = () => ({
    id: randomUUID(),
    userId: OWNER_ID,
    groupId: null,
    base: null,
    name: `C ${randomUUID().slice(0, 8)}`,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
});
const LIMITS = DEFAULT_RESOURCE_LIMITS;

async function harness(repos: ContractRepositories, events?: (inner: IEventRepository) => IEventRepository) {
    const world = await installmentWorldOn(repos);
    const recorder = new TransactionalDomainEventRecorder({
        events: events ? events(repos.eventRepository) : repos.eventRepository,
        unitOfWork: repos.unitOfWork,
        bus: new DomainEventBus(),
    });
    const resolver = categoryResolver(repos);
    const editor = (maxActive?: number) =>
        new EditInstallmentPurchase(
            repos.installmentPurchaseRepository,
            repos.accountRepository,
            repos.movementRepository,
            repos.personalDebtRepository,
            resolver,
            repos.userRepository,
            repos.unitOfWork,
            recorder,
            () => NOW,
            undefined,
            maxActive === undefined ? undefined : { ...LIMITS, installment_purchases: maxActive },
        );
    const edit = (purchaseId: string, request: InstallmentEditRequest, maxActive?: number) =>
        editor(maxActive).execute({ context: ctx(OWNER_ID), purchaseId, ...request });
    const preview = (purchaseId: string, request: InstallmentEditRequest) =>
        editor().preview({ context: ctx(OWNER_ID), purchaseId, ...request });

    const card = async (creditLimitInCents = 10_000_000) =>
        world.account(OWNER_ID, AccountType.CREDIT, creditLimitInCents);
    // Alta real en la fecha dada: las mensualidades vencidas hasta hoy se cargan una a una como haría el job.
    const bought = async (accountId: string, total: number, installments: number, on = "2026-09-20") => {
        world.setNow(new Date(`${on}T18:00:00Z`));
        const created = await world.create(ctx(OWNER_ID), accountId, {
            totalAmountInCents: total,
            totalInstallments: installments,
            monthlyPaymentInCents: Math.ceil(total / installments),
        });
        world.setNow(NOW);
        const stored = await repos.installmentPurchaseRepository.findById(created.id);
        assert.ok(stored);
        if (stored.isChargeDue({ year: 2026, month: 12, day: 11 })) {
            await world.charge(created.id, stored.paidInstallments + 1);
        }
        return created.id;
    };
    const load = async (purchaseId: string) => {
        const purchase = await repos.installmentPurchaseRepository.findById(purchaseId);
        assert.ok(purchase);
        return purchase;
    };
    const money = async (accountId: string) => {
        const account = await repos.accountRepository.findById(accountId);
        assert.ok(account);
        return {
            balance: account.currentBalance.amountInCents,
            reserved: account.installmentReserved.amountInCents,
        };
    };
    const movementsOf = async (purchaseId: string) =>
        (await repos.movementRepository.findByInstallmentPurchase(purchaseId))
            .map((movement) => ({
                id: movement.id,
                type: movement.type,
                cents: movement.amount.amountInCents,
                number: movement.installmentNumber,
                category: movement.category,
                description: movement.description,
                date: movement.date.toISOString(),
            }))
            .sort((a, b) => (a.id < b.id ? -1 : 1));

    // R10: cargos más adelantos igualan lo cubierto y la reserva de la tarjeta es la deuda restante de sus compras.
    const assertSquare = async (accountId: string, label = "") => {
        const purchases = await repos.installmentPurchaseRepository.findByAccount(accountId);
        let reserved = 0;
        for (const purchase of purchases) {
            const rows = await movementsOf(purchase.id);
            const spent = rows
                .filter((row) => row.type === MovementType.EXPENSE)
                .reduce((sum, row) => sum + row.cents, 0);
            const refunded = rows
                .filter((row) => row.type === MovementType.INCOME)
                .reduce((s, row) => s + row.cents, 0);
            const covered =
                purchase.monthlyPayment.amountInCents * (purchase.paidInstallments + purchase.advancedInstallments) +
                purchase.partialPaidInCents;
            assert.equal(spent, covered, `${label} cubierto`);
            assert.equal(refunded, purchase.status === "CANCELLED" ? covered : 0, `${label} reembolso`);
            if (purchase.status !== "CANCELLED") reserved += purchase.remainingDebt.amountInCents;
            const numbers = rows.flatMap((row) => (row.number === null ? [] : [row.number])).sort((a, b) => a - b);
            assert.deepEqual(
                numbers,
                Array.from({ length: purchase.paidInstallments }, (_, i) => i + 1),
                `${label} numeros`,
            );
        }
        assert.equal((await money(accountId)).reserved, reserved, `${label} reserva`);
    };

    const committed = async (purchaseId: string): Promise<number> => {
        const purchase = await load(purchaseId);
        return purchase.monthlyPayment.amountInCents * purchase.totalInstallments;
    };

    const debtOn = async (purchaseId: string, accountId: string, amountInCents: number) => {
        const purchase = await load(purchaseId);
        const contact = Contact.create({
            id: randomUUID(),
            ownerUserId: OWNER_ID,
            name: `C ${randomUUID()}`,
            now: NOW,
        });
        await repos.contactRepository.save(contact);
        const debt = PersonalDebt.create({
            id: randomUUID(),
            creditorUserId: OWNER_ID,
            contactId: contact.id,
            concept: "Parte",
            amountInCents,
            origin: PersonalDebtOrigin.INSTALLMENT_PURCHASE,
            purchaseId,
            creditorAccountId: accountId,
            date: NOW,
            installmentCount: purchase.totalInstallments,
            chargedInstallments: purchase.paidInstallments,
            advancedInstallments: purchase.advancedInstallments,
        });
        await repos.personalDebtRepository.save(debt);
        return debt.id;
    };

    const snapshot = async (accountId: string, purchaseId: string) => ({
        money: await money(accountId),
        movements: await movementsOf(purchaseId),
        purchase: await load(purchaseId).then((p) => [
            p.totalAmount.amountInCents,
            p.totalInstallments,
            p.monthlyPayment.amountInCents,
            p.paidInstallments,
            p.advancedInstallments,
            p.partialPaidInCents,
            p.status,
        ]),
        debts: (await repos.personalDebtRepository.findByPurchase(purchaseId)).map((debt) => [
            debt.amountInCents,
            debt.installmentCount,
            debt.chargedInstallments,
            debt.status,
        ]),
        events: (await world.events()).length,
    });

    const reschedule = new ChangeInstallmentPostingDate(
        repos.installmentPurchaseRepository,
        repos.accountRepository,
        repos.movementRepository,
        repos.unitOfWork,
        recorder,
        () => NOW,
        undefined,
        new SyncDebtsForPurchase(repos.personalDebtRepository, recorder, () => NOW),
        repos.userRepository,
        resolver,
    );
    const archive = new ArchiveScopedCategory(
        new PersonalCategoryAccess(
            repos.userRepository,
            repos.recurringPaymentRepository,
            repos.accountRepository,
            repos.installmentPurchaseRepository,
        ),
        resolver,
        repos.ownCategoryRepository,
        repos.unitOfWork,
    );
    const freshUser = async (): Promise<string> => {
        const id = randomUUID();
        await repos.userRepository.save(
            User.create({ id, email: `${id}@example.test`, passwordHash: "opaque-hash", name: "Temporal" }),
        );
        return id;
    };
    const editAs = (userId: string, purchaseId: string, request: InstallmentEditRequest) =>
        editor().execute({ context: ctx(userId), purchaseId, ...request });

    return {
        reschedule,
        archive,
        freshUser,
        editAs,
        world,
        recorder,
        resolver,
        edit,
        preview,
        card,
        bought,
        load,
        money,
        movementsOf,
        assertSquare,
        committed,
        debtOn,
        snapshot,
    };
}

export function defineInstallmentEditContract(label: string, start: () => Promise<InstallmentEditBackend>): void {
    void describe(`installment purchase edit: ${label}`, () => {
        async function withHarness(
            body: (h: Awaited<ReturnType<typeof harness>>, repos: ContractRepositories) => Promise<void>,
        ): Promise<void> {
            const backend = await start();
            try {
                await body(await harness(backend.repos), backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("N102 R9-R14: ediciones encadenadas con cargos, adelantos y un pago mantienen el cuadre", () =>
            withHarness(async (h, repos) => {
                const card = await h.card();
                const cash = Account.create({
                    id: randomUUID(),
                    userId: OWNER_ID,
                    name: "Efectivo",
                    type: AccountType.CASH,
                });
                cash.transferIn(Money.fromCents(1_000_000));
                await repos.accountRepository.save(cash);
                const id = await h.bought(card.id, 12_000, 12);
                await new RegisterCardPayment(
                    repos.movementRepository,
                    repos.accountRepository,
                    repos.unitOfWork,
                ).execute({
                    cardAccountId: card.id,
                    sourceAccountId: cash.id,
                    amountInCents: 2_500,
                    context: ctx(OWNER_ID),
                });
                const payments = async () =>
                    (await repos.movementRepository.findByAccount(cash.id)).map((row) => row.amount.amountInCents);
                const sum = async () => {
                    const { balance, reserved } = await h.money(card.id);
                    return balance + reserved;
                };
                await h.world.advance(ctx(OWNER_ID), id, 2);
                await h.world.advance(ctx(OWNER_ID), id, { amountInCents: 500 });
                await h.assertSquare(card.id, "inicial");

                let applied = 0;
                let rejected = 0;
                let seed = 7;
                const random = (max: number) => {
                    seed = (seed * 48_271) % 2_147_483_647;
                    return seed % max;
                };
                for (let step = 0; step < 40; step += 1) {
                    const total = 1_000 + random(20_000);
                    const installments = 1 + random(24);
                    const before = await h.snapshot(card.id, id);
                    const beforeSum = await sum();
                    const beforeCommitted = await h.committed(id);
                    const request = { totalAmountInCents: total, totalInstallments: installments };
                    const tag = `paso ${String(step)} T=${String(total)} n=${String(installments)}`;
                    try {
                        const simulated = await h.preview(id, request);
                        assert.deepEqual(await h.snapshot(card.id, id), before, `${tag} simular no escribe`);
                        const result = await h.edit(id, request);
                        applied += 1;
                        assert.equal(result.cardDebtChangeInCents, simulated.cardDebtChangeInCents, tag);
                        assert.equal(result.cardDebtChangeInCents, (await h.committed(id)) - beforeCommitted, tag);
                        assert.equal((await sum()) - beforeSum, result.cardDebtChangeInCents, tag);
                        const purchase = await h.load(id);
                        assert.equal(purchase.monthlyPayment.amountInCents, Math.ceil(total / installments), tag);
                        const advances = (rows: { type: MovementType; number: number | null; cents: number }[]) =>
                            rows.filter((row) => row.number === null).map((row) => row.cents);
                        assert.deepEqual(advances(await h.movementsOf(id)), advances(before.movements), tag);
                    } catch (error) {
                        if (error instanceof assert.AssertionError) throw error;
                        rejected += 1;
                        assert.equal((error as { reason?: string }).reason, "advances_exceed_total", String(error));
                        assert.deepEqual(await h.snapshot(card.id, id), before, `${tag} rechazo sin escrituras`);
                    }
                    await h.assertSquare(card.id, tag);
                    assert.deepEqual(await payments(), [2_500], tag);
                }
                assert.ok(
                    applied >= 10 && rejected >= 1,
                    `${String(applied)} aplicadas, ${String(rejected)} rechazadas`,
                );
            }));

        void test("N102 R1: un fallo al final revierte cargos, saldo, reserva, compra, deudas y eventos", () =>
            withHarness(async (_, repos) => {
                const injected = new Error("falla al registrar el evento de la deuda");
                let fail = false;
                const h = await harness(repos, (inner) =>
                    around(inner, {
                        append: (target, event) =>
                            fail && event.type === "personal_debt.installments_synced"
                                ? Promise.reject(injected)
                                : target.append(event),
                    }),
                );
                const card = await h.card();
                const id = await h.bought(card.id, 12_000, 12);
                await h.debtOn(id, card.id, 3_000);
                const before = await h.snapshot(card.id, id);
                fail = true;
                await assert.rejects(h.edit(id, { totalAmountInCents: 4_000, totalInstallments: 2 }), injected);
                fail = false;
                assert.deepEqual(await h.snapshot(card.id, id), before);
                await h.edit(id, { totalAmountInCents: 4_000, totalInstallments: 2 });
                await h.assertSquare(card.id);
                assert.equal((await h.load(id)).status, "SETTLED");
            }));

        void test("N102 R19, R20: el adaptador guarda el importe y las cuotas nuevas de las deudas", () =>
            withHarness(async (h, repos) => {
                const card = await h.card();
                const id = await h.bought(card.id, 12_000, 12);
                const debtId = await h.debtOn(id, card.id, 3_000);
                await h.edit(id, { totalInstallments: 6, debtAmounts: [{ debtId, amountInCents: 2_000 }] });
                const stored = await repos.personalDebtRepository.findById(debtId);
                assert.deepEqual(
                    [stored?.amountInCents, stored?.installmentCount, stored?.chargedInstallments],
                    [2_000, 6, (await h.load(id)).paidInstallments],
                );
            }));

        void test("N102 R25: la edicion contra el job no carga dos veces", () =>
            withHarness(async (h) => {
                const card = await h.card();
                h.world.setNow(new Date("2026-11-20T18:00:00Z"));
                const created = await h.world.create(ctx(OWNER_ID), card.id);
                h.world.setNow(NOW);
                const results = await Promise.allSettled([
                    h.edit(created.id, { totalAmountInCents: 9_000 }),
                    h.world.charge(created.id, 2),
                ]);
                assert.deepEqual(
                    results.map((result) => result.status),
                    ["fulfilled", "fulfilled"],
                );
                await h.assertSquare(card.id);
                assert.equal((await h.load(created.id)).paidInstallments, 1);
                assert.deepEqual(await h.money(card.id), { balance: 1_500, reserved: 7_500 });
            }));

        void test("N102 R25: la edicion contra un adelanto queda serializada", () =>
            withHarness(async (h) => {
                const card = await h.card();
                const id = await h.bought(card.id, 12_000, 12);
                const results = await Promise.allSettled([
                    h.edit(id, { totalAmountInCents: 6_000 }),
                    h.world.advance(ctx(OWNER_ID), id, 3),
                ]);
                assert.deepEqual(
                    results.map((result) => result.status),
                    ["fulfilled", "fulfilled"],
                );
                await h.assertSquare(card.id);
                const { balance, reserved } = await h.money(card.id);
                assert.equal(balance + reserved, 6_000);
            }));

        void test("N102 R15, R25: la edicion contra la cancelacion deja la tarjeta en cero", () =>
            withHarness(async (h) => {
                const card = await h.card();
                const id = await h.bought(card.id, 12_000, 12);
                const [edited, cancelled] = await Promise.allSettled([
                    h.edit(id, { totalAmountInCents: 6_000 }),
                    h.world.cancel(ctx(OWNER_ID), id),
                ]);
                assert.equal(cancelled.status, "fulfilled");
                if (edited.status === "rejected") assert.match(String(edited.reason), /cancelled/);
                await h.assertSquare(card.id);
                assert.deepEqual(await h.money(card.id), { balance: 0, reserved: 0 });
                await assert.rejects(h.edit(id, { totalAmountInCents: 1_234 }), /cancelled/);
            }));

        void test("N102 R25: la edicion contra el cambio de fecha de asiento queda serializada", () =>
            withHarness(async (h) => {
                const card = await h.card();
                const id = await h.bought(card.id, 12_000, 12);
                const created = (await h.load(id)).startDate.toISOString().slice(0, 10);
                const results = await Promise.allSettled([
                    h.edit(id, { totalInstallments: 6 }),
                    h.reschedule.execute({
                        context: ctx(OWNER_ID),
                        purchaseId: id,
                        postedDate: { year: 2026, month: 10, day: Number(created.slice(8)) - 2 },
                    }),
                ]);
                assert.deepEqual(
                    results.map((result) => result.status),
                    ["fulfilled", "fulfilled"],
                );
                await h.assertSquare(card.id);
                const { balance, reserved } = await h.money(card.id);
                assert.equal(balance + reserved, 12_000);
            }));

        void test("N102 R25: la edicion contra un pago a la tarjeta no toca el pago", () =>
            withHarness(async (h, repos) => {
                const card = await h.card();
                const cash = Account.create({
                    id: randomUUID(),
                    userId: OWNER_ID,
                    name: "Efectivo",
                    type: AccountType.CASH,
                });
                cash.transferIn(Money.fromCents(100_000));
                await repos.accountRepository.save(cash);
                const id = await h.bought(card.id, 12_000, 12);
                const before = await h.money(card.id);
                const results = await Promise.allSettled([
                    h.edit(id, { totalAmountInCents: 6_000 }),
                    new RegisterCardPayment(
                        repos.movementRepository,
                        repos.accountRepository,
                        repos.unitOfWork,
                    ).execute({
                        cardAccountId: card.id,
                        sourceAccountId: cash.id,
                        amountInCents: 1_000,
                        context: ctx(OWNER_ID),
                    }),
                ]);
                assert.deepEqual(
                    results.map((result) => result.status),
                    ["fulfilled", "fulfilled"],
                );
                await h.assertSquare(card.id);
                const after = await h.money(card.id);
                assert.equal(after.balance + after.reserved, before.balance + before.reserved - 6_000 - 1_000);
            }));

        void test("N102 R25: dos ediciones simultaneas dejan el resultado de una y cuadran", () =>
            withHarness(async (h) => {
                const card = await h.card();
                const id = await h.bought(card.id, 12_000, 12);
                const results = await Promise.allSettled([
                    h.edit(id, { totalInstallments: 6 }),
                    h.edit(id, { totalInstallments: 2 }),
                    h.edit(id, { totalAmountInCents: 18_000 }),
                ]);
                assert.ok(results.every((result) => result.status === "fulfilled"));
                await h.assertSquare(card.id);
                assert.equal((await h.load(id)).totalAmount.amountInCents, 18_000);
            }));

        void test("N102 R8, R25: asignar una categoria contra su archivado nunca deja una compra activa con ella archivada", () =>
            withHarness(async (h, repos) => {
                const card = await h.card();
                const id = await h.bought(card.id, 12_000, 12);
                const category = ownCategory();
                await repos.ownCategoryRepository.save(category);
                const [edited, archived] = await Promise.allSettled([
                    h.edit(id, { category: category.id }),
                    h.archive.execute({ context: ctx(OWNER_ID), targetId: OWNER_ID, categoryId: category.id }),
                ]);
                const stored = (await repos.ownCategoryRepository.listByScope({ userId: OWNER_ID })).find(
                    (row) => row.id === category.id,
                );
                if (edited.status === "fulfilled") {
                    assert.equal(archived.status, "rejected");
                    assert.equal(stored?.archivedAt, null);
                    assert.equal((await h.load(id)).category, category.id);
                } else {
                    assert.equal(archived.status, "fulfilled");
                    assert.equal((await h.load(id)).category, null);
                }
                await h.assertSquare(card.id);
            }));

        // Liquidada de una mensualidad con una categoria propia que despues se archivo.
        async function settledWithArchived(h: Harness, repos: ContractRepositories) {
            const card = await h.card();
            const created = await h.world.create(ctx(OWNER_ID), card.id, {
                totalInstallments: 1,
                monthlyPaymentInCents: 6_000,
            });
            const category = ownCategory();
            await repos.ownCategoryRepository.save(category);
            await h.edit(created.id, { category: category.id });
            await repos.ownCategoryRepository.save({ ...category, archivedAt: NOW });
            assert.equal((await h.load(created.id)).status, "SETTLED");
            return { card, id: created.id, category: category.id };
        }

        const archivedCategory = { reason: "category_archived", field: "category" };

        void test("N102 R7: reactivar por edicion una liquidada con categoria archivada se rechaza sin escrituras", () =>
            withHarness(async (h, repos) => {
                const { card, id, category } = await settledWithArchived(h, repos);
                const before = await h.snapshot(card.id, id);
                for (const request of [{ totalInstallments: 6 }, { totalInstallments: 6, category }]) {
                    await assert.rejects(h.edit(id, request), archivedCategory);
                    await assert.rejects(h.preview(id, request), archivedCategory);
                }
                assert.deepEqual(await h.snapshot(card.id, id), before);

                await h.edit(id, { totalAmountInCents: 9_000, description: "Sigue liquidada" });
                assert.equal((await h.load(id)).status, "SETTLED");
                await h.preview(id, { totalInstallments: 6, category: "RENT" });
                await h.edit(id, { totalInstallments: 6, category: null });
                assert.deepEqual([(await h.load(id)).status, (await h.load(id)).category], ["ACTIVE", null]);
                await h.assertSquare(card.id);
            }));

        void test("N102 R7: reactivar por fecha de asiento una liquidada con categoria archivada se rechaza", () =>
            withHarness(async (h, repos) => {
                const { card, id } = await settledWithArchived(h, repos);
                const before = await h.snapshot(card.id, id);
                const request = { context: ctx(OWNER_ID), purchaseId: id, postedDate: LATER };
                await assert.rejects(h.reschedule.execute(request), archivedCategory);
                await assert.rejects(h.reschedule.preview(request), archivedCategory);
                assert.deepEqual(await h.snapshot(card.id, id), before);

                await h.edit(id, { category: "RENT" });
                await h.reschedule.execute(request);
                assert.equal((await h.load(id)).status, "ACTIVE");
                await h.assertSquare(card.id);
            }));

        void test("N102 R7, R25: reactivar contra el archivado nunca deja una activa con la categoria archivada", () =>
            withHarness(async (h, repos) => {
                for (const reactivate of ["edit", "reschedule"] as const) {
                    for (const archiveFirst of [false, true]) {
                        const card = await h.card();
                        const created = await h.world.create(ctx(OWNER_ID), card.id, {
                            totalInstallments: 1,
                            monthlyPaymentInCents: 6_000,
                        });
                        const category = ownCategory();
                        await repos.ownCategoryRepository.save(category);
                        await h.edit(created.id, { category: category.id });
                        const operations = [
                            () =>
                                reactivate === "edit"
                                    ? h.edit(created.id, { totalInstallments: 6 })
                                    : h.reschedule.execute({
                                          context: ctx(OWNER_ID),
                                          purchaseId: created.id,
                                          postedDate: LATER,
                                      }),
                            () =>
                                h.archive.execute({
                                    context: ctx(OWNER_ID),
                                    targetId: OWNER_ID,
                                    categoryId: category.id,
                                }),
                        ];
                        if (archiveFirst) operations.reverse();
                        const results = await Promise.allSettled(operations.map((run) => run()));
                        assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
                        const stored = (await repos.ownCategoryRepository.listByScope({ userId: OWNER_ID })).find(
                            (row) => row.id === category.id,
                        );
                        const archived = stored?.archivedAt !== null;
                        assert.notEqual((await h.load(created.id)).isActive, archived);
                        await h.assertSquare(card.id);
                    }
                }
            }));

        void test("N102 R25, R26: la edicion contra el borrado de la cuenta no deja restos, con y sin categoria", () =>
            withHarness(async (h, repos) => {
                for (const request of [
                    { description: "Otra" },
                    { description: "Otra", category: "RENT" },
                    { totalAmountInCents: 6_000 },
                ]) {
                    const user = await h.freshUser();
                    const card = await h.world.account(user, AccountType.CREDIT);
                    const created = await h.world.create(ctx(user), card.id);
                    const [edited, erased] = await Promise.allSettled([
                        h.editAs(user, created.id, request),
                        erasureFor(repos).erase({ userId: user, actorId: user }),
                    ]);
                    assert.equal(erased.status, "fulfilled", String(erased.status === "rejected" && erased.reason));
                    if (edited.status === "rejected") {
                        assert.match(String(edited.reason), /NotFound|not found/);
                    }
                    assert.equal(await repos.installmentPurchaseRepository.findById(created.id), null);
                    assert.deepEqual(await repos.movementRepository.findByInstallmentPurchase(created.id), []);
                }
            }));

        void test("N102 R14: un aumento contra un alta nunca rebasa el limite de la tarjeta", () =>
            withHarness(async (h) => {
                const card = await h.card(20_000);
                const id = await h.bought(card.id, 12_000, 12);
                const results = await Promise.allSettled([
                    h.edit(id, { totalAmountInCents: 18_000 }),
                    h.world.create(ctx(OWNER_ID), card.id),
                ]);
                assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
                const { balance, reserved } = await h.money(card.id);
                assert.ok(balance + reserved <= 20_000);
                await h.assertSquare(card.id);
            }));

        void test("N102 R16: reactivar una liquidada contra un alta respeta el tope de compras activas", () =>
            withHarness(async (h, repos) => {
                const card = await h.card();
                const id = await h.bought(card.id, 2_000, 2, "2026-09-20");
                assert.equal((await h.load(id)).status, "SETTLED");
                const create = new CreateInstallmentPurchaseForOwner(
                    repos.installmentPurchaseRepository,
                    repos.accountRepository,
                    repos.movementRepository,
                    repos.unitOfWork,
                    h.recorder,
                    () => NOW,
                    undefined,
                    repos.userRepository,
                    { ...LIMITS, installment_purchases: 1 },
                );
                const results = await Promise.allSettled([
                    h.edit(id, { totalInstallments: 12 }, 1),
                    create.execute({
                        context: ctx(OWNER_ID),
                        accountId: card.id,
                        description: "Nueva",
                        totalAmountInCents: 6_000,
                        totalInstallments: 6,
                        monthlyPaymentInCents: 1_000,
                    }),
                ]);
                assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
                const active = await repos.installmentPurchaseRepository.findActiveByAccounts([card.id]);
                assert.equal(active.length, 1);
                await h.assertSquare(card.id);
            }));
    });
}
