import { randomUUID } from "node:crypto";
import { chargeNextOn } from "../support/charge-next-installment.js";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Account } from "../../src/domain/entities/account.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { civilToIso, type CivilDate } from "../../src/domain/civil-date.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { AccountType, MovementType, PurchaseCycle } from "../../src/domain/enums.js";
import { UniqueConstraintViolationError } from "../../src/domain/errors.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { DEMO_USER_ID } from "./fixtures.js";
import { User } from "../../src/domain/entities/user.js";
import { erasureFor } from "../support/account-erasure-support.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const NOT_A_UUID = "not-a-uuid";
const PAGE = { page: 1, limit: 50 } as const;

function newCard(): Account {
    return Account.create({
        id: randomUUID(),
        userId: DEMO_USER_ID,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 10_000_000,
        cutOffDay: 15,
    });
}

function newPurchase(
    accountId: string,
    overrides: Partial<{ description: string; totalInstallments: number; monthlyPaymentInCents: number }> = {},
): InstallmentPurchase {
    const totalInstallments = overrides.totalInstallments ?? 6;
    const monthlyPaymentInCents = overrides.monthlyPaymentInCents ?? 1_000;
    return InstallmentPurchase.create({
        id: randomUUID(),
        accountId,
        description: overrides.description ?? "Laptop",
        totalAmountInCents: monthlyPaymentInCents * totalInstallments,
        totalInstallments,
        monthlyPaymentInCents,
    });
}

export function defineInstallmentPurchaseRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`installment purchase repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        async function seed(
            repos: ContractRepositories,
            prices: readonly number[],
        ): Promise<{ card: Account; purchases: InstallmentPurchase[] }> {
            const card = newCard();
            await repos.accountRepository.save(card);
            const purchases: InstallmentPurchase[] = [];
            for (const [index, monthly] of prices.entries()) {
                const purchase = newPurchase(card.id, {
                    description: `Compra ${String(index)}`,
                    monthlyPaymentInCents: monthly,
                });
                await repos.installmentPurchaseRepository.save(purchase);
                purchases.push(purchase);
            }
            return { card, purchases };
        }

        void test("N93 R1: la fecha de asiento se guarda y los movimientos se leen por compra", () =>
            withRepos(async (repos) => {
                const { card, purchases } = await seed(repos, [1_000, 2_000]);
                const [first, second] = purchases;
                assert.equal((await repos.installmentPurchaseRepository.findById(first.id))?.postedDate, null);
                first.reschedule({
                    postedDate: { year: 2026, month: 12, day: 10 },
                    paidInstallments: 1,
                    nextChargeDate: { year: 2027, month: 1, day: 15 },
                });
                await repos.installmentPurchaseRepository.save(first);
                const stored = await repos.installmentPurchaseRepository.findById(first.id);
                assert.deepEqual(stored?.postedDate, { year: 2026, month: 12, day: 10 });
                assert.equal(stored.paidInstallments, 1);

                const charge = (purchaseId: string, installmentNumber: number) =>
                    Movement.create({
                        id: randomUUID(),
                        accountId: card.id,
                        type: MovementType.EXPENSE,
                        amountInCents: 1_000,
                        description: "Cargo",
                        installmentPurchaseId: purchaseId,
                        installmentNumber,
                    });
                const mine = [charge(first.id, 2), charge(first.id, 1)];
                for (const movement of [...mine, charge(second.id, 1)]) await repos.movementRepository.save(movement);
                assert.deepEqual(
                    (await repos.movementRepository.findByInstallmentPurchase(first.id)).map((movement) => movement.id),
                    mine.map((movement) => movement.id),
                );
                assert.deepEqual(await repos.movementRepository.findByInstallmentPurchase(NOT_A_UUID), []);
            }));

        void test("R11: findActiveByAccounts lee en lote solo compras activas de las cuentas pedidas, ordenadas por cuenta, alta e id", () =>
            withRepos(async (repos) => {
                const first = await seed(repos, [1_000, 2_000, 3_000]);
                const second = await seed(repos, [4_000, 5_000]);
                const third = await seed(repos, [6_000]);
                first.purchases[1].cancel();
                await repos.installmentPurchaseRepository.save(first.purchases[1]);

                const found = await repos.installmentPurchaseRepository.findActiveByAccounts([
                    second.card.id,
                    first.card.id,
                    "not-a-uuid",
                ]);
                assert.deepEqual(
                    new Set(found.map((item) => item.id)),
                    new Set([first.purchases[0], first.purchases[2], ...second.purchases].map((item) => item.id)),
                );
                const keys = found.map((item) => [item.accountId, item.createdAt.getTime(), item.id] as const);
                assert.deepEqual(
                    keys,
                    [...keys].sort(
                        (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) || a[1] - b[1] || (a[2] < b[2] ? -1 : 1),
                    ),
                );
                assert.ok(found.every((item) => item.accountId !== third.card.id));
                assert.deepEqual(await repos.installmentPurchaseRepository.findActiveByAccounts([]), []);
                assert.deepEqual(await repos.installmentPurchaseRepository.findActiveByAccounts([NOT_A_UUID]), []);
            }));

        void test("R15: search sin orden explicito devuelve createdAt descendente con desempate por insercion", () =>
            withRepos(async (repos) => {
                const { card, purchases } = await seed(repos, [1_000, 2_000, 3_000]);
                const page = await repos.installmentPurchaseRepository.search({ ...PAGE, accountIds: [card.id] });
                assert.equal(page.total, 3);
                assert.deepEqual(
                    page.items.map((item) => item.id),
                    purchases.map((item) => item.id).reverse(),
                );
            }));

        void test("R15: search ordena por mensualidad y monto total en ambas direcciones", () =>
            withRepos(async (repos) => {
                const { card, purchases } = await seed(repos, [3_000, 1_000, 2_000]);
                const byMonthlyAsc = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountIds: [card.id],
                    sortBy: "monthlyPaymentInCents",
                    order: "asc",
                });
                assert.deepEqual(
                    byMonthlyAsc.items.map((item) => item.monthlyPayment.amountInCents),
                    [1_000, 2_000, 3_000],
                );
                const byTotalDesc = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountIds: [card.id],
                    sortBy: "totalAmountInCents",
                    order: "desc",
                });
                assert.deepEqual(
                    byTotalDesc.items.map((item) => item.id),
                    [purchases[0], purchases[2], purchases[1]].map((item) => item.id),
                );
            }));

        void test("R15: search con la misma clave desempata de forma estable por insercion", () =>
            withRepos(async (repos) => {
                const { card, purchases } = await seed(repos, [1_000, 1_000, 1_000]);
                const asc = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountIds: [card.id],
                    sortBy: "monthlyPaymentInCents",
                    order: "asc",
                });
                assert.deepEqual(
                    asc.items.map((item) => item.id),
                    purchases.map((item) => item.id),
                );
                const desc = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountIds: [card.id],
                    sortBy: "monthlyPaymentInCents",
                    order: "desc",
                });
                assert.deepEqual(
                    desc.items.map((item) => item.id),
                    purchases.map((item) => item.id).reverse(),
                );
            }));

        void test("R15: search pagina con total estable y sin repetir elementos", () =>
            withRepos(async (repos) => {
                const { card, purchases } = await seed(repos, [1_000, 2_000, 3_000, 4_000, 5_000]);
                const query = { accountIds: [card.id], sortBy: "monthlyPaymentInCents", order: "asc" } as const;
                const first = await repos.installmentPurchaseRepository.search({ ...query, page: 1, limit: 2 });
                const second = await repos.installmentPurchaseRepository.search({ ...query, page: 2, limit: 2 });
                const third = await repos.installmentPurchaseRepository.search({ ...query, page: 3, limit: 2 });
                const beyond = await repos.installmentPurchaseRepository.search({ ...query, page: 4, limit: 2 });
                assert.deepEqual([first.total, second.total, third.total, beyond.total], [5, 5, 5, 5]);
                assert.deepEqual(
                    [...first.items, ...second.items, ...third.items].map((item) => item.id),
                    purchases.map((item) => item.id),
                );
                assert.equal(beyond.items.length, 0);
            }));

        void test("R15: search filtra por active y el total refleja el filtro", () =>
            withRepos(async (repos) => {
                const { card, purchases } = await seed(repos, [1_000, 2_000, 3_000]);
                const cancelled = purchases[1];
                assert.ok(cancelled);
                cancelled.cancel();
                await repos.installmentPurchaseRepository.save(cancelled);
                const active = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountIds: [card.id],
                    active: true,
                });
                const inactive = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountIds: [card.id],
                    active: false,
                });
                const all = await repos.installmentPurchaseRepository.search({ ...PAGE, accountIds: [card.id] });
                assert.equal(active.total, 2);
                assert.ok(active.items.every((item) => item.isActive));
                assert.deepEqual(
                    inactive.items.map((item) => item.id),
                    [cancelled.id],
                );
                assert.equal(all.total, 3);
            }));

        void test("R15: search aisla por cuenta y no mezcla compras de otras tarjetas", () =>
            withRepos(async (repos) => {
                const mine = await seed(repos, [1_000, 2_000]);
                const other = await seed(repos, [9_000]);
                const page = await repos.installmentPurchaseRepository.search({ ...PAGE, accountIds: [mine.card.id] });
                assert.equal(page.total, 2);
                assert.ok(page.items.every((item) => item.accountId === mine.card.id));
                const otherPage = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountIds: [other.card.id],
                });
                assert.deepEqual(
                    otherPage.items.map((item) => item.id),
                    other.purchases.map((item) => item.id),
                );
            }));

        void test("R15: search con cuenta inexistente o mal formada no devuelve resultados", () =>
            withRepos(async (repos) => {
                for (const accountId of [randomUUID(), NOT_A_UUID]) {
                    const page = await repos.installmentPurchaseRepository.search({ ...PAGE, accountIds: [accountId] });
                    assert.deepEqual(page, { items: [], total: 0 });
                }
            }));

        void test("R15: search devuelve copias con contadores, no el objeto almacenado", () =>
            withRepos(async (repos) => {
                const { card, purchases } = await seed(repos, [1_000]);
                const [found] = (await repos.installmentPurchaseRepository.search({ ...PAGE, accountIds: [card.id] }))
                    .items;
                assert.ok(found);
                chargeNextOn(found);
                const reloaded = await repos.installmentPurchaseRepository.findById(purchases[0].id);
                assert.equal(reloaded?.paidInstallments, 0);
            }));

        const day = (year: number, month: number, date: number): CivilDate => ({ year, month, day: date });

        function scheduled(accountId: string, today: CivilDate): InstallmentPurchase {
            return InstallmentPurchase.create({
                id: randomUUID(),
                accountId,
                description: "Programada",
                totalAmountInCents: 6_000,
                totalInstallments: 6,
                monthlyPaymentInCents: 1_000,
                schedule: { chargeDay: 13, today, cycle: null },
            });
        }

        void test("R17: chargeDay y nextChargeDate sobreviven al guardado y la lectura", () =>
            withRepos(async (repos) => {
                const card = newCard();
                await repos.accountRepository.save(card);
                const purchase = scheduled(card.id, day(2026, 12, 11));
                await repos.installmentPurchaseRepository.save(purchase);
                const found = await repos.installmentPurchaseRepository.findById(purchase.id);
                assert.ok(found?.nextChargeDate);
                assert.equal(found.chargeDay, 13);
                assert.equal(civilToIso(found.nextChargeDate), "2026-12-13");
                const legacy = newPurchase(card.id);
                await repos.installmentPurchaseRepository.save(legacy);
                assert.equal((await repos.installmentPurchaseRepository.findById(legacy.id))?.nextChargeDate, null);
            }));

        void test("R12: el abono parcial sobrevive al guardado y la lectura", () =>
            withRepos(async (repos) => {
                const card = newCard();
                await repos.accountRepository.save(card);
                const purchase = newPurchase(card.id, { totalInstallments: 10, monthlyPaymentInCents: 300 });
                purchase.prepayAmount(Money.fromCents(2_600));
                await repos.installmentPurchaseRepository.save(purchase);
                const found = await repos.installmentPurchaseRepository.findById(purchase.id);
                assert.equal(found?.partialPaidInCents, 200);
                assert.equal(found.advancedInstallments, 8);
                assert.equal(found.remainingDebt.amountInCents, 400);
            }));

        void test("R17/R24: reserva y ciclo de la cuenta sobreviven al guardado y la lectura", () =>
            withRepos(async (repos) => {
                const card = Account.create({
                    id: randomUUID(),
                    userId: DEMO_USER_ID,
                    name: "Cierre",
                    type: AccountType.CREDIT,
                    creditLimitInCents: 1_000_000,
                    cutOffDay: 20,
                    cutOffDayPurchaseCycle: PurchaseCycle.CLOSING,
                });
                card.reserveCredit(Money.fromCents(250_000));
                card.refund(Money.fromCents(10_000));
                await repos.accountRepository.save(card);
                const found = await repos.accountRepository.findById(card.id);
                assert.ok(found);
                assert.equal(found.installmentReserved.amountInCents, 250_000);
                assert.equal(found.cutOffDayPurchaseCycle, PurchaseCycle.CLOSING);
                assert.equal(found.currentBalance.amountInCents, -10_000);
                assert.equal(found.availableCredit?.amountInCents, 750_000);
            }));

        void test("R7: findDueForCharge devuelve activas con fecha vencida, por id, con cursor y limite", () =>
            withRepos(async (repos) => {
                const card = newCard();
                await repos.accountRepository.save(card);
                const due = [scheduled(card.id, day(2026, 11, 1)), scheduled(card.id, day(2026, 11, 2))];
                const later = scheduled(card.id, day(2026, 12, 20));
                const cancelled = scheduled(card.id, day(2026, 11, 3));
                cancelled.cancel();
                const legacy = newPurchase(card.id);
                for (const purchase of [...due, later, cancelled, legacy]) {
                    await repos.installmentPurchaseRepository.save(purchase);
                }
                const today = day(2026, 12, 13);
                const dueIds = due.map((purchase) => purchase.id).sort();
                const all = await repos.installmentPurchaseRepository.findDueForCharge({
                    today,
                    afterId: null,
                    limit: 10,
                });
                assert.deepEqual(
                    all.map((purchase) => purchase.id),
                    dueIds,
                );
                const first = await repos.installmentPurchaseRepository.findDueForCharge({
                    today,
                    afterId: null,
                    limit: 1,
                });
                assert.deepEqual(
                    first.map((purchase) => purchase.id),
                    [dueIds[0]],
                );
                const rest = await repos.installmentPurchaseRepository.findDueForCharge({
                    today,
                    afterId: dueIds[0],
                    limit: 5,
                });
                assert.deepEqual(
                    rest.map((purchase) => purchase.id),
                    [dueIds[1]],
                );
                const withLegacy = await repos.installmentPurchaseRepository.findDueForCharge({
                    today,
                    afterId: null,
                    limit: 10,
                    includeUnscheduled: true,
                });
                assert.deepEqual(
                    withLegacy.map((purchase) => purchase.id),
                    [...dueIds, legacy.id].sort(),
                );
                assert.deepEqual(
                    await repos.installmentPurchaseRepository.findDueForCharge({
                        today: day(2026, 11, 1),
                        afterId: null,
                        limit: 5,
                    }),
                    [],
                );
            }));

        const ownCategory = (userId: string) => ({
            id: randomUUID(),
            userId,
            groupId: null,
            base: null,
            name: "Mascotas",
            archivedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
        });

        void test("N102 R5, R8, R26: la categoria se guarda, cuenta solo en compras activas y referencia la propia", () =>
            withRepos(async (repos) => {
                const custom = ownCategory(DEMO_USER_ID);
                await repos.ownCategoryRepository.save(custom);
                const { card, purchases } = await seed(repos, [1_000, 2_000, 3_000]);
                const [first, second, third] = purchases;
                assert.equal((await repos.installmentPurchaseRepository.findById(first.id))?.category, null);
                assert.equal(await repos.ownCategoryRepository.isReferenced(custom.id), false);
                first.categorize(custom.id);
                second.categorize("OTHER");
                third.categorize(custom.id);
                third.cancel();
                for (const purchase of purchases) await repos.installmentPurchaseRepository.save(purchase);
                const stored = await repos.installmentPurchaseRepository.findById(first.id);
                assert.equal(stored?.category, custom.id);
                const count = (ids: string[], category: string) =>
                    repos.installmentPurchaseRepository.countActiveByCategory(ids, category);
                assert.equal(await count([card.id], custom.id), 1);
                assert.equal(await count([card.id], "OTHER"), 1);
                assert.equal(await count([randomUUID(), NOT_A_UUID], custom.id), 0);
                assert.equal(await count([], custom.id), 0);
                assert.equal(await repos.ownCategoryRepository.isReferenced(custom.id), true);
                first.categorize(null);
                await repos.installmentPurchaseRepository.save(first);
                assert.equal((await repos.installmentPurchaseRepository.findById(first.id))?.category, null);
                assert.equal(await repos.ownCategoryRepository.isReferenced(custom.id), true);
            }));

        void test("N102 R26: borrar la cuenta con una compra de categoria propia deja sin compras ni categorias", () =>
            withRepos(async (repos) => {
                const user = User.create({
                    id: randomUUID(),
                    name: "Categorizada",
                    email: "categorizada@example.com",
                    passwordHash: "hash",
                });
                await repos.userRepository.save(user);
                const custom = ownCategory(user.id);
                await repos.ownCategoryRepository.save(custom);
                const card = Account.create({
                    id: randomUUID(),
                    userId: user.id,
                    name: "Tarjeta",
                    type: AccountType.CREDIT,
                    creditLimitInCents: 10_000_000,
                    cutOffDay: 15,
                });
                await repos.accountRepository.save(card);
                const purchase = newPurchase(card.id);
                purchase.categorize(custom.id);
                await repos.installmentPurchaseRepository.save(purchase);
                await repos.movementRepository.save(
                    Movement.create({
                        id: randomUUID(),
                        accountId: card.id,
                        type: MovementType.EXPENSE,
                        amountInCents: 1_000,
                        category: custom.id,
                        description: "cargo",
                        installmentPurchaseId: purchase.id,
                        installmentNumber: 1,
                    }),
                );

                await erasureFor(repos).erase({ userId: user.id, actorId: user.id });

                assert.equal(await repos.installmentPurchaseRepository.findById(purchase.id), null);
                assert.deepEqual(await repos.ownCategoryRepository.listByScope({ userId: user.id }), []);
                assert.deepEqual(await repos.movementRepository.findByInstallmentPurchase(purchase.id), []);
            }));

        void test("R6/R17: dos movimientos con el mismo numero de mensualidad de una compra se rechazan", () =>
            withRepos(async (repos) => {
                const { card, purchases } = await seed(repos, [1_000]);
                const make = (installmentNumber: number | null): Movement =>
                    Movement.create({
                        id: randomUUID(),
                        accountId: card.id,
                        type: MovementType.EXPENSE,
                        amountInCents: 1_000,
                        description: "cargo",
                        installmentPurchaseId: purchases[0].id,
                        installmentNumber,
                    });
                await repos.movementRepository.save(make(1));
                await repos.movementRepository.save(make(2));
                await repos.movementRepository.save(make(null));
                await repos.movementRepository.save(make(null));
                await assert.rejects(repos.movementRepository.save(make(1)), UniqueConstraintViolationError);
            }));

        void test("R15: id mal formado en findById y findByIdForUpdate devuelve null", () =>
            withRepos(async (repos) => {
                assert.equal(await repos.installmentPurchaseRepository.findById(NOT_A_UUID), null);
                assert.equal(await repos.installmentPurchaseRepository.findByIdForUpdate(NOT_A_UUID), null);
                assert.deepEqual(await repos.installmentPurchaseRepository.findByAccount(NOT_A_UUID), []);
            }));

        function shaped(
            accountId: string,
            at: number,
            props: { next: CivilDate | null; state?: "ACTIVE" | "SETTLED" | "CANCELLED" },
        ): InstallmentPurchase {
            const state = props.state ?? "ACTIVE";
            return InstallmentPurchase.restore({
                id: randomUUID(),
                accountId,
                description: `Compra ${String(at)}`,
                totalAmount: Money.fromCents(6_000),
                totalInstallments: 6,
                paidInstallments: state === "SETTLED" ? 6 : 1,
                advancedInstallments: 0,
                monthlyPayment: Money.fromCents(1_000),
                active: state === "ACTIVE",
                chargeDay: 6,
                nextChargeDate: state === "ACTIVE" ? props.next : null,
                startDate: new Date(Date.UTC(2026, 9, 1, 0, 0, at)),
                createdAt: new Date(Date.UTC(2026, 9, 1, 0, 0, at)),
            });
        }

        async function seedOrdering(repos: ContractRepositories) {
            const a = newCard();
            const b = newCard();
            const stranger = newCard();
            for (const card of [a, b, stranger]) await repos.accountRepository.save(card);
            const ordered = [
                shaped(a.id, 1, { next: day(2027, 1, 6) }),
                shaped(b.id, 2, { next: day(2027, 1, 18) }),
                shaped(a.id, 3, { next: day(2027, 1, 18) }),
                shaped(b.id, 4, { next: null }),
                shaped(a.id, 5, { next: null, state: "SETTLED" }),
                shaped(b.id, 6, { next: null, state: "CANCELLED" }),
            ];
            const foreign = shaped(stranger.id, 7, { next: day(2026, 12, 1) });
            for (const purchase of [ordered[3], ordered[5], ordered[1], ordered[0], foreign, ordered[4], ordered[2]]) {
                await repos.installmentPurchaseRepository.save(purchase);
            }
            return { a, b, stranger, ordered, foreign };
        }

        void test("N83 R4: sortBy nextChargeDate asc pone vigentes por fecha (sin fecha al final) y luego terminadas; desc es el inverso exacto", () =>
            withRepos(async (repos) => {
                const { a, b, ordered } = await seedOrdering(repos);
                const accountIds = [b.id, a.id];
                const ids = ordered.map((purchase) => purchase.id);
                const asc = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountIds,
                    sortBy: "nextChargeDate",
                    order: "asc",
                });
                assert.equal(asc.total, 6);
                assert.deepEqual(
                    asc.items.map((item) => item.id),
                    ids,
                );
                const desc = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountIds,
                    sortBy: "nextChargeDate",
                    order: "desc",
                });
                assert.deepEqual(
                    desc.items.map((item) => item.id),
                    [...ids].reverse(),
                );
            }));

        void test("N83 R2, R4: paginar de a 1 y de a 4 por nextChargeDate recupera la misma secuencia sin repetir ni omitir", () =>
            withRepos(async (repos) => {
                const { a, b, ordered } = await seedOrdering(repos);
                const expected = ordered.map((purchase) => purchase.id);
                for (const [limit, pages] of [
                    [1, 6],
                    [4, 2],
                ] as const) {
                    const seen: string[] = [];
                    for (let page = 1; page <= pages; page += 1) {
                        const result = await repos.installmentPurchaseRepository.search({
                            page,
                            limit,
                            accountIds: [a.id, b.id],
                            sortBy: "nextChargeDate",
                            order: "asc",
                        });
                        assert.equal(result.total, 6);
                        seen.push(...result.items.map((item) => item.id));
                    }
                    assert.deepEqual(seen, expected);
                }
            }));

        void test("N83 R1, R3: search con varias cuentas excluye las ajenas, aplica active y descarta ids mal formados", () =>
            withRepos(async (repos) => {
                const { a, b, stranger, ordered, foreign } = await seedOrdering(repos);
                const both = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountIds: [a.id, NOT_A_UUID, b.id],
                });
                assert.deepEqual(new Set(both.items.map((item) => item.id)), new Set(ordered.map((item) => item.id)));
                const active = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountIds: [a.id, b.id],
                    active: true,
                });
                assert.equal(active.total, 4);
                const finished = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountIds: [a.id, b.id],
                    active: false,
                });
                assert.deepEqual(finished.items.map((item) => item.id).sort(), [ordered[4].id, ordered[5].id].sort());
                const only = await repos.installmentPurchaseRepository.search({ ...PAGE, accountIds: [stranger.id] });
                assert.deepEqual(
                    only.items.map((item) => item.id),
                    [foreign.id],
                );
                assert.deepEqual(await repos.installmentPurchaseRepository.search({ ...PAGE, accountIds: [] }), {
                    items: [],
                    total: 0,
                });
                assert.deepEqual(
                    await repos.installmentPurchaseRepository.search({ ...PAGE, accountIds: [NOT_A_UUID] }),
                    { items: [], total: 0 },
                );
            }));

        void test("N83 R12, R16: countByAccounts agrupa por cuenta y estado, omite cuentas sin compras y descarta ids mal formados", () =>
            withRepos(async (repos) => {
                const { a, b, stranger } = await seedOrdering(repos);
                const empty = newCard();
                await repos.accountRepository.save(empty);
                const counts = await repos.installmentPurchaseRepository.countByAccounts([
                    a.id,
                    b.id,
                    empty.id,
                    NOT_A_UUID,
                ]);
                const key = (row: { accountId: string; active: boolean; count: number }) =>
                    `${row.accountId}:${String(row.active)}:${String(row.count)}`;
                assert.deepEqual(
                    counts.map(key).sort(),
                    [`${a.id}:true:2`, `${a.id}:false:1`, `${b.id}:true:2`, `${b.id}:false:1`].sort(),
                );
                assert.ok(counts.every((row) => row.accountId !== stranger.id && row.accountId !== empty.id));
                assert.deepEqual(await repos.installmentPurchaseRepository.countByAccounts([]), []);
                assert.deepEqual(await repos.installmentPurchaseRepository.countByAccounts([NOT_A_UUID]), []);
            }));
    });
}
