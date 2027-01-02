import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { addDays } from "../../src/domain/civil-date.js";
import { todayIn } from "../../src/application/business-date.js";
import { Account } from "../../src/domain/entities/account.js";
import { Contact } from "../../src/domain/entities/contact.js";
import { DebtCollection } from "../../src/domain/entities/debt-collection.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { PersonalDebt } from "../../src/domain/entities/personal-debt.js";
import {
    AccountType,
    MovementType,
    PersonalDebtCancelReason,
    PersonalDebtOrigin,
    PersonalDebtStatus,
} from "../../src/domain/enums.js";
import { UniqueConstraintViolationError } from "../../src/domain/errors.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";
import { DEFAULT_TIME_ZONE } from "../../src/domain/time-zone-catalog.js";

const NOT_A_UUID = "not-a-uuid";
const PAGE = { page: 1, limit: 50 } as const;
const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 1, 10, minute));

export async function seedWorld(repos: ContractRepositories, userId = DEMO_USER_ID) {
    const account = Account.create({ id: randomUUID(), userId, name: "Banco", type: AccountType.DEBIT });
    await repos.accountRepository.save(account);
    const card = Account.create({
        id: randomUUID(),
        userId,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
        cutOffDay: 10,
    });
    await repos.accountRepository.save(card);
    const contact = Contact.create({ id: randomUUID(), ownerUserId: userId, name: `C ${randomUUID()}`, now: at(0) });
    await repos.contactRepository.save(contact);
    const expense = async (cents = 1_000) => {
        const movement = Movement.create({
            id: randomUUID(),
            accountId: account.id,
            type: MovementType.EXPENSE,
            amountInCents: cents,
            description: "Gasto",
            date: at(1),
        });
        await repos.movementRepository.save(movement);
        return movement;
    };
    const today = addDays(todayIn(new Date(), DEFAULT_TIME_ZONE), -1);
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: card.id,
        description: "Laptop",
        totalAmountInCents: 3_000,
        totalInstallments: 10,
        monthlyPaymentInCents: 300,
        schedule: { chargeDay: 10, today, cycle: null },
    });
    await repos.installmentPurchaseRepository.save(purchase);
    const contactOf = async (name: string) => {
        const extra = Contact.create({ id: randomUUID(), ownerUserId: userId, name, now: at(0) });
        await repos.contactRepository.save(extra);
        return extra;
    };
    const debtOn = (
        movementId: string,
        overrides: Partial<Parameters<typeof PersonalDebt.create>[0]> = {},
    ): PersonalDebt =>
        PersonalDebt.create({
            id: randomUUID(),
            creditorUserId: userId,
            contactId: contact.id,
            concept: "Cena",
            amountInCents: 300,
            origin: PersonalDebtOrigin.MOVEMENT,
            movementId,
            creditorAccountId: account.id,
            date: at(1),
            now: at(2),
            ...overrides,
        });
    return { account, card, contact, expense, purchase, contactOf, debtOn };
}

export function definePersonalDebtRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`personal debt repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("N65 R11, R19: la fecha de vencimiento se guarda, se cambia y se quita", () =>
            withRepos(async (repos) => {
                const world = await seedWorld(repos);
                const debt = world.debtOn((await world.expense()).id, {
                    dueDate: { year: 2026, month: 12, day: 31 },
                });
                const stored = async () => (await repos.personalDebtRepository.findById(debt.id))?.dueDate;
                await repos.personalDebtRepository.save(debt);
                assert.deepEqual(await stored(), { year: 2026, month: 12, day: 31 });
                await repos.personalDebtRepository.save(debt.withDueDate({ year: 2027, month: 1, day: 1 }, at(5)));
                assert.deepEqual(await stored(), { year: 2027, month: 1, day: 1 });
                await repos.personalDebtRepository.save(debt.withDueDate(null, at(6)));
                assert.equal(await stored(), null);
            }));

        void test("R23: save y findById conservan todos los campos de una deuda de movimiento, de compra y de prestamo", () =>
            withRepos(async (repos) => {
                const world = await seedWorld(repos);
                const movement = await world.expense();
                const plain = world.debtOn(movement.id, { idempotencyKey: "clave-12345678", fingerprint: "abc" });
                const loanOutflow = Movement.create({
                    id: randomUUID(),
                    accountId: world.account.id,
                    type: MovementType.EXPENSE,
                    amountInCents: 400,
                    description: "Prestamo",
                    date: at(1),
                    isCashLoan: true,
                });
                await repos.movementRepository.save(loanOutflow);
                const loan = world.debtOn(loanOutflow.id, { origin: PersonalDebtOrigin.CASH_LOAN, amountInCents: 400 });
                const msi = PersonalDebt.create({
                    id: randomUUID(),
                    creditorUserId: DEMO_USER_ID,
                    contactId: world.contact.id,
                    concept: "Laptop",
                    amountInCents: 1_000,
                    origin: PersonalDebtOrigin.INSTALLMENT_PURCHASE,
                    purchaseId: world.purchase.id,
                    creditorAccountId: world.card.id,
                    date: at(1),
                    installmentCount: 10,
                    chargedInstallments: 2,
                    advancedInstallments: 1,
                    now: at(2),
                })
                    .applyCollection(250, at(3))
                    .cancel(PersonalDebtCancelReason.PURCHASE_CANCELLED, at(4));
                for (const debt of [plain, loan, msi]) {
                    await repos.personalDebtRepository.save(debt);
                    const found = await repos.personalDebtRepository.findById(debt.id);
                    assert.ok(found);
                    assert.deepEqual(found.toProps(), debt.toProps());
                    assert.equal((await repos.personalDebtRepository.findById(debt.id.toUpperCase()))?.id, debt.id);
                }
                const settled = plain.applyCollection(300, at(5));
                await repos.personalDebtRepository.save(settled);
                assert.deepEqual((await repos.personalDebtRepository.findById(plain.id))?.toProps(), settled.toProps());
            }));

        void test("R7: search filtra por acreedor, estado, contacto, cuenta y fechas, ordena y pagina con desempate por id", () =>
            withRepos(async (repos) => {
                const world = await seedWorld(repos);
                const other = await seedWorld(repos, OTHER_USER_ID);
                const second = await world.contactOf("Segundo");
                const movement = await world.expense(5_000);
                const a = world.debtOn(movement.id, { amountInCents: 100, now: at(10) });
                const b = world
                    .debtOn(movement.id, { amountInCents: 200, contactId: second.id, now: at(11) })
                    .applyCollection(200, at(12));
                const c = world.debtOn(movement.id, { amountInCents: 300, date: at(30), now: at(13) });
                const foreign = other.debtOn((await other.expense()).id, { amountInCents: 999 });
                for (const debt of [a, b, c, foreign]) await repos.personalDebtRepository.save(debt);
                const search = async (query: Record<string, unknown>) =>
                    (
                        await repos.personalDebtRepository.search({
                            ...PAGE,
                            creditorUserId: DEMO_USER_ID,
                            ...query,
                        })
                    ).items.map((debt) => debt.id);

                assert.deepEqual(await search({}), [c.id, b.id, a.id]);
                assert.deepEqual(await search({ order: "asc" }), [a.id, b.id, c.id]);
                assert.deepEqual(await search({ status: PersonalDebtStatus.SETTLED }), [b.id]);
                assert.deepEqual(await search({ contactId: second.id }), [b.id]);
                assert.deepEqual(await search({ accountId: world.account.id }), [c.id, b.id, a.id]);
                assert.deepEqual(await search({ accountId: world.card.id }), []);
                assert.deepEqual(await search({ from: at(20) }), [c.id]);
                assert.deepEqual(await search({ to: at(20) }), [b.id, a.id]);
                assert.deepEqual(await search({ sortBy: "amountInCents", order: "asc" }), [a.id, b.id, c.id]);
                assert.deepEqual(await search({ sortBy: "remainingInCents", order: "desc" }), [c.id, a.id, b.id]);
                const page = await repos.personalDebtRepository.search({
                    page: 2,
                    limit: 2,
                    creditorUserId: DEMO_USER_ID,
                    sortBy: "amountInCents",
                    order: "asc",
                });
                assert.deepEqual(
                    page.items.map((debt) => debt.id),
                    [c.id],
                );
                assert.equal(page.total, 3);
                assert.deepEqual(await repos.personalDebtRepository.search({ ...PAGE, creditorUserId: NOT_A_UUID }), {
                    items: [],
                    total: 0,
                });
            }));

        void test("R1/R8/R21: sumas, conteos, resumen de activas y existencia respetan estado y acreedor", () =>
            withRepos(async (repos) => {
                const world = await seedWorld(repos);
                const second = await world.contactOf("Segundo");
                const movement = await world.expense(5_000);
                const a = world.debtOn(movement.id, { amountInCents: 100 });
                const b = world
                    .debtOn(movement.id, { amountInCents: 200, contactId: second.id })
                    .cancel(PersonalDebtCancelReason.CREDITOR, at(5));
                const c = world.debtOn(movement.id, { amountInCents: 400, contactId: second.id });
                for (const debt of [a, b, c]) await repos.personalDebtRepository.save(debt);
                const store = repos.personalDebtRepository;

                assert.equal(await store.sumOpenByMovement(movement.id), 500);
                assert.equal(await store.sumOpenByMovement(NOT_A_UUID), 0);
                assert.equal(await store.countOpenByCreditor(DEMO_USER_ID), 2);
                assert.deepEqual(
                    (await store.findActiveByCreditor(DEMO_USER_ID)).map((debt) => debt.id).sort(),
                    [a.id, c.id].sort(),
                );
                assert.deepEqual((await store.findByMovementIds([movement.id, NOT_A_UUID])).length, 3);
                assert.equal(await store.hasOpenForContact(world.contact.id), true);
                assert.equal(await store.hasOpenForContact(second.id), true);
                await store.save(c.applyCollection(400, at(6)));
                assert.equal(await store.hasOpenForContact(second.id), false);
                assert.equal(await store.hasAnyForContact(second.id), true);
                assert.equal(await store.hasAnyForContact(NOT_A_UUID), false);
                assert.equal(await store.existsAsCreditor(DEMO_USER_ID), true);
                assert.equal(await store.existsAsCreditor(OTHER_USER_ID), false);
                await repos.unitOfWork.run(() => store.lockCreditor(DEMO_USER_ID));
            }));

        void test("R4/R14/R23: unicos de clave de idempotencia, compra y contacto abiertos, y movimiento de prestamo", () =>
            withRepos(async (repos) => {
                const world = await seedWorld(repos);
                const second = await world.contactOf("Segundo");
                const movement = await world.expense(5_000);
                const store = repos.personalDebtRepository;

                const keyed = world.debtOn(movement.id, { idempotencyKey: "clave-12345678", fingerprint: "f" });
                await store.save(keyed);
                assert.equal((await store.findByIdempotencyKey(DEMO_USER_ID, "clave-12345678"))?.id, keyed.id);
                assert.equal(await store.findByIdempotencyKey(OTHER_USER_ID, "clave-12345678"), null);
                await assert.rejects(
                    store.save(world.debtOn(movement.id, { idempotencyKey: "clave-12345678", fingerprint: "f" })),
                    UniqueConstraintViolationError,
                );

                const share = (contactId: string) =>
                    PersonalDebt.create({
                        id: randomUUID(),
                        creditorUserId: DEMO_USER_ID,
                        contactId,
                        concept: "Laptop",
                        amountInCents: 500,
                        origin: PersonalDebtOrigin.INSTALLMENT_PURCHASE,
                        purchaseId: world.purchase.id,
                        creditorAccountId: world.card.id,
                        date: at(1),
                        installmentCount: 10,
                        now: at(2),
                    });
                const first = share(world.contact.id);
                await store.save(first);
                await assert.rejects(store.save(share(world.contact.id)), UniqueConstraintViolationError);
                await store.save(share(second.id));
                assert.equal(
                    (await store.findOpenByPurchaseAndContact(world.purchase.id, world.contact.id))?.id,
                    first.id,
                );
                assert.equal(await store.sumOpenByPurchase(world.purchase.id), 1_000);
                const lockedIds = await repos.unitOfWork.run(async () =>
                    (await store.findByPurchaseForUpdate(world.purchase.id)).map((debt) => debt.id),
                );
                assert.equal(lockedIds.length, 2);
                assert.deepEqual(lockedIds, [...lockedIds].sort());
                await store.save(first.cancel(PersonalDebtCancelReason.PURCHASE_CANCELLED, at(3)));
                await store.save(share(world.contact.id));
                assert.equal(await store.findOpenByPurchaseAndContact(world.purchase.id, NOT_A_UUID), null);

                const outflow = Movement.create({
                    id: randomUUID(),
                    accountId: world.account.id,
                    type: MovementType.EXPENSE,
                    amountInCents: 300,
                    description: "Prestamo",
                    date: at(1),
                    isCashLoan: true,
                });
                await repos.movementRepository.save(outflow);
                await store.save(world.debtOn(outflow.id, { origin: PersonalDebtOrigin.CASH_LOAN }));
                await assert.rejects(
                    store.save(
                        world.debtOn(outflow.id, { origin: PersonalDebtOrigin.CASH_LOAN, contactId: second.id }),
                    ),
                    UniqueConstraintViolationError,
                );
            }));

        void test("R9/R23: cobros: save, findById, findByIds, search mas reciente primero, conteo y clave unica por deuda", () =>
            withRepos(async (repos) => {
                const world = await seedWorld(repos);
                const movement = await world.expense();
                const debt = world.debtOn(movement.id);
                const other = world.debtOn(movement.id);
                await repos.personalDebtRepository.save(debt);
                await repos.personalDebtRepository.save(other);
                const make = (minute: number, overrides: Record<string, unknown> = {}) =>
                    DebtCollection.create({
                        id: randomUUID(),
                        debtId: debt.id,
                        amountInCents: 10 + minute,
                        accountId: world.account.id,
                        note: "nota ñ",
                        now: at(minute),
                        ...overrides,
                    });
                const first = make(1, { idempotencyKey: "cobro-12345678", fingerprint: "x" });
                const second = make(2);
                const third = make(3);
                const store = repos.debtCollectionRepository;
                for (const collection of [first, second, third]) await store.save(collection);

                assert.deepEqual((await store.findById(first.id))?.toProps(), first.toProps());
                assert.equal(await store.findById(NOT_A_UUID), null);
                assert.deepEqual(
                    (await store.findByIds([first.id, third.id, NOT_A_UUID])).map((item) => item.id).sort(),
                    [first.id, third.id].sort(),
                );
                assert.deepEqual(
                    (await store.search({ debtId: debt.id, page: 1, limit: 50 })).items.map((item) => item.id),
                    [third.id, second.id, first.id],
                );
                const page = await store.search({ debtId: debt.id, page: 2, limit: 2 });
                assert.deepEqual(
                    page.items.map((item) => item.id),
                    [first.id],
                );
                assert.equal(page.total, 3);
                assert.equal(await store.countByDebt(debt.id), 3);
                assert.equal(await store.countByDebt(other.id), 0);
                assert.equal((await store.findByIdempotencyKey(debt.id, "cobro-12345678"))?.id, first.id);
                assert.equal(await store.findByIdempotencyKey(other.id, "cobro-12345678"), null);
                await assert.rejects(
                    store.save(make(4, { idempotencyKey: "cobro-12345678", fingerprint: "x" })),
                    UniqueConstraintViolationError,
                );
                await store.save(
                    DebtCollection.create({
                        id: randomUUID(),
                        debtId: other.id,
                        amountInCents: 5,
                        accountId: world.account.id,
                        idempotencyKey: "cobro-12345678",
                        now: at(5),
                    }),
                );

                const batch = await store.findByDebtsAndKey([debt.id, other.id, NOT_A_UUID], "cobro-12345678");
                assert.deepEqual(batch.map((item) => item.debtId).sort(), [debt.id, other.id].sort());
                assert.deepEqual(
                    (await store.findByDebtsAndKey([debt.id], "cobro-12345678")).map((item) => item.id),
                    [first.id],
                );
                assert.deepEqual(await store.findByDebtsAndKey([debt.id], "otra-clave-1234"), []);
                assert.deepEqual(await store.findByDebtsAndKey([], "cobro-12345678"), []);
            }));

        void test("R15/R25: los movimientos conservan la marca de prestamo y el enlace al cobro, y se encuentran por cobro", () =>
            withRepos(async (repos) => {
                const world = await seedWorld(repos);
                const debt = world.debtOn((await world.expense()).id);
                await repos.personalDebtRepository.save(debt);
                const collection = DebtCollection.create({
                    id: randomUUID(),
                    debtId: debt.id,
                    amountInCents: 100,
                    accountId: world.account.id,
                    now: at(3),
                });
                await repos.debtCollectionRepository.save(collection);
                const income = Movement.create({
                    id: randomUUID(),
                    accountId: world.account.id,
                    type: MovementType.INCOME,
                    amountInCents: 100,
                    description: "Cobro",
                    date: at(3),
                    debtCollectionId: collection.id,
                });
                await repos.movementRepository.save(income);
                const found = await repos.movementRepository.findById(income.id);
                assert.equal(found?.debtCollectionId, collection.id);
                assert.ok(found);
                assert.equal(found.isCashLoan, false);
                const ids = await repos.movementRepository.findIdsByCollectionIds([collection.id, NOT_A_UUID]);
                assert.deepEqual([...ids], [[collection.id, income.id]]);
                assert.equal((await repos.movementRepository.findIdsByCollectionIds([])).size, 0);
            }));
    });
}
