import { randomUUID } from "node:crypto";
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
                const page = await repos.installmentPurchaseRepository.search({ ...PAGE, accountId: card.id });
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
                    accountId: card.id,
                    sortBy: "monthlyPaymentInCents",
                    order: "asc",
                });
                assert.deepEqual(
                    byMonthlyAsc.items.map((item) => item.monthlyPayment.amountInCents),
                    [1_000, 2_000, 3_000],
                );
                const byTotalDesc = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountId: card.id,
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
                    accountId: card.id,
                    sortBy: "monthlyPaymentInCents",
                    order: "asc",
                });
                assert.deepEqual(
                    asc.items.map((item) => item.id),
                    purchases.map((item) => item.id),
                );
                const desc = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountId: card.id,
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
                const query = { accountId: card.id, sortBy: "monthlyPaymentInCents", order: "asc" } as const;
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
                    accountId: card.id,
                    active: true,
                });
                const inactive = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountId: card.id,
                    active: false,
                });
                const all = await repos.installmentPurchaseRepository.search({ ...PAGE, accountId: card.id });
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
                const page = await repos.installmentPurchaseRepository.search({ ...PAGE, accountId: mine.card.id });
                assert.equal(page.total, 2);
                assert.ok(page.items.every((item) => item.accountId === mine.card.id));
                const otherPage = await repos.installmentPurchaseRepository.search({
                    ...PAGE,
                    accountId: other.card.id,
                });
                assert.deepEqual(
                    otherPage.items.map((item) => item.id),
                    other.purchases.map((item) => item.id),
                );
            }));

        void test("R15: search con cuenta inexistente o mal formada no devuelve resultados", () =>
            withRepos(async (repos) => {
                for (const accountId of [randomUUID(), NOT_A_UUID]) {
                    const page = await repos.installmentPurchaseRepository.search({ ...PAGE, accountId });
                    assert.deepEqual(page, { items: [], total: 0 });
                }
            }));

        void test("R15: search devuelve copias con contadores, no el objeto almacenado", () =>
            withRepos(async (repos) => {
                const { card, purchases } = await seed(repos, [1_000]);
                const [found] = (await repos.installmentPurchaseRepository.search({ ...PAGE, accountId: card.id }))
                    .items;
                assert.ok(found);
                found.chargeNext();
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
                schedule: { chargeDay: 13, today, cycle: PurchaseCycle.NEXT },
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
    });
}
