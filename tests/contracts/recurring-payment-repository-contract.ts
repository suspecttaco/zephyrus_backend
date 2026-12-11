import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { CivilDate } from "../../src/domain/civil-date.js";
import { Account } from "../../src/domain/entities/account.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { RecurringPayment } from "../../src/domain/entities/recurring-payment.js";
import { AccountType, MovementCategory, MovementType, RecurringFrequency } from "../../src/domain/enums.js";
import { UniqueConstraintViolationError } from "../../src/domain/errors.js";
import type { RecurringPaymentSearchQuery } from "../../src/domain/repositories/recurring-payment-repository.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const NOT_A_UUID = "not-a-uuid";
const PAGE = { page: 1, limit: 50 } as const;
const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 1, 10, minute));
const day = (iso: string): CivilDate => {
    const [year, month, date] = iso.split("-").map(Number);
    return { year, month, day: date };
};

async function newAccount(repos: ContractRepositories, userId = DEMO_USER_ID): Promise<Account> {
    const account = Account.create({ id: randomUUID(), userId, name: "Cuenta", type: AccountType.DEBIT });
    await repos.accountRepository.save(account);
    return account;
}

function newPayment(
    accountId: string,
    overrides: Partial<{
        id: string;
        userId: string;
        name: string;
        amountInCents: number;
        frequency: RecurringFrequency;
        payDay: number;
        payMonth: number | null;
        category: MovementCategory | null;
        processingDays: number;
        minute: number;
    }> = {},
): RecurringPayment {
    return RecurringPayment.create({
        id: overrides.id ?? randomUUID(),
        userId: overrides.userId ?? DEMO_USER_ID,
        name: overrides.name ?? `Pago ${randomUUID()}`,
        amountInCents: overrides.amountInCents ?? 59900,
        frequency: overrides.frequency ?? RecurringFrequency.MONTHLY,
        payDay: overrides.payDay ?? 12,
        payMonth: overrides.payMonth ?? null,
        startDate: day("2026-12-01"),
        accountId,
        category: overrides.category === undefined ? MovementCategory.UTILITIES : overrides.category,
        processingDays: overrides.processingDays ?? 0,
        now: at(overrides.minute ?? 0),
    });
}

function confirmation(accountId: string, paymentId: string, occurrence: string, amountInCents = 59900): Movement {
    return Movement.create({
        id: randomUUID(),
        accountId,
        type: MovementType.EXPENSE,
        amountInCents,
        category: MovementCategory.UTILITIES,
        description: "Internet",
        date: at(5),
        createdAt: at(5),
        postedDate: day("2026-12-16"),
        recurringPaymentId: paymentId,
        occurrenceDate: day(occurrence),
    });
}

export function defineRecurringPaymentRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`recurring payment repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        const idsOf = async (repos: ContractRepositories, query: Partial<RecurringPaymentSearchQuery>) =>
            (await repos.recurringPaymentRepository.search({ ...PAGE, userId: DEMO_USER_ID, ...query })).items.map(
                (payment) => payment.id,
            );

        void test("R15: save y findById conservan todos los campos, incluido texto hostil", () =>
            withRepos(async (repos) => {
                const account = await newAccount(repos);
                const payment = newPayment(account.id, {
                    name: `O'Brien "x" ñ 日本 '); DROP TABLE pagos_recurrentes;--`,
                    frequency: RecurringFrequency.YEARLY,
                    payDay: 29,
                    payMonth: 2,
                    processingDays: 4,
                });
                await repos.recurringPaymentRepository.save(payment);
                const found = await repos.recurringPaymentRepository.findById(payment.id);
                assert.ok(found);
                assert.deepEqual(found, payment);
                assert.equal(
                    (await repos.recurringPaymentRepository.findById(payment.id.toUpperCase()))?.id,
                    payment.id,
                );
            }));

        void test("R15: un id inexistente o mal formado devuelve null y nada se encuentra", () =>
            withRepos(async (repos) => {
                const repository = repos.recurringPaymentRepository;
                assert.equal(await repository.findById(randomUUID()), null);
                assert.equal(await repository.findById(NOT_A_UUID), null);
                assert.equal(await repository.findByIdForUpdate(NOT_A_UUID), null);
                assert.deepEqual(await repository.search({ ...PAGE, userId: NOT_A_UUID }), { items: [], total: 0 });
                assert.deepEqual(await repository.findAllByUser(NOT_A_UUID), []);
                assert.equal(await repository.countByUser(NOT_A_UUID), 0);
                assert.equal(await repository.existsByAccount(NOT_A_UUID), false);
                assert.deepEqual(
                    await repository.findConfirmedOccurrences([NOT_A_UUID], day("2026-12-01"), day("2027-01-01")),
                    [],
                );
                await repository.delete(NOT_A_UUID);
            }));

        void test("R15: save sobre un id existente reemplaza lo editable y conserva dueno y alta", () =>
            withRepos(async (repos) => {
                const account = await newAccount(repos);
                const other = await newAccount(repos);
                const payment = newPayment(account.id);
                await repos.recurringPaymentRepository.save(payment);
                const edited = payment.update(
                    {
                        name: "Fibra",
                        amountInCents: 80000,
                        frequency: RecurringFrequency.WEEKLY,
                        payDay: 3,
                        payMonth: null,
                        startDate: day("2026-12-02"),
                        accountId: other.id,
                        category: null,
                        processingDays: 2,
                    },
                    at(30),
                );
                await repos.recurringPaymentRepository.save(edited);
                const found = await repos.recurringPaymentRepository.findById(payment.id);
                assert.ok(found);
                assert.equal(found.name, "Fibra");
                assert.equal(found.amount.amountInCents, 80000);
                assert.equal(found.frequency, RecurringFrequency.WEEKLY);
                assert.equal(found.accountId, other.id);
                assert.equal(found.category, null);
                assert.equal(found.userId, DEMO_USER_ID);
                assert.equal(found.createdAt.getTime(), at(0).getTime());
                assert.equal(found.updatedAt.getTime(), at(30).getTime());
                assert.equal(await repos.recurringPaymentRepository.countByUser(DEMO_USER_ID), 1);
            }));

        void test("R2: search pagina, filtra por cuenta, frecuencia y categoria y nunca mezcla duenos", () =>
            withRepos(async (repos) => {
                const repository = repos.recurringPaymentRepository;
                const one = await newAccount(repos);
                const two = await newAccount(repos);
                const foreign = await newAccount(repos, OTHER_USER_ID);
                const a = newPayment(one.id, { name: "Agua", amountInCents: 300, minute: 1 });
                const b = newPayment(one.id, {
                    name: "Beca",
                    amountInCents: 100,
                    frequency: RecurringFrequency.WEEKLY,
                    payDay: 2,
                    category: null,
                    minute: 2,
                });
                const c = newPayment(two.id, { name: "Cable", amountInCents: 200, minute: 3 });
                const stranger = newPayment(foreign.id, { name: "Ajeno", userId: OTHER_USER_ID });
                for (const payment of [c, a, b, stranger]) await repository.save(payment);

                assert.deepEqual(await idsOf(repos, {}), [a.id, b.id, c.id]);
                assert.deepEqual(await idsOf(repos, { sortBy: "amountInCents" }), [b.id, c.id, a.id]);
                assert.deepEqual(await idsOf(repos, { sortBy: "name", order: "desc" }), [c.id, b.id, a.id]);
                assert.deepEqual(await idsOf(repos, { sortBy: "createdAt", order: "desc" }), [c.id, b.id, a.id]);
                assert.deepEqual(await idsOf(repos, { accountId: two.id }), [c.id]);
                assert.deepEqual(await idsOf(repos, { frequency: RecurringFrequency.WEEKLY }), [b.id]);
                assert.deepEqual(await idsOf(repos, { category: MovementCategory.UTILITIES }), [a.id, c.id]);
                assert.deepEqual(await idsOf(repos, { accountId: NOT_A_UUID }), []);
                const second = await repository.search({ page: 2, limit: 2, userId: DEMO_USER_ID });
                assert.deepEqual(
                    second.items.map((payment) => payment.id),
                    [c.id],
                );
                assert.equal(second.total, 3);
                assert.deepEqual(await repository.search({ ...PAGE, userId: randomUUID() }), { items: [], total: 0 });
            }));

        void test("R2: el orden por id es estable y respeta la direccion", () =>
            withRepos(async (repos) => {
                const account = await newAccount(repos);
                const payments = [1, 2, 3].map((minute) => newPayment(account.id, { name: "Igual", minute }));
                for (const payment of payments) await repos.recurringPaymentRepository.save(payment);
                const ascending = [...payments].map((payment) => payment.id).sort();
                assert.deepEqual(await idsOf(repos, { sortBy: "id" }), ascending);
                assert.deepEqual(await idsOf(repos, { sortBy: "id", order: "desc" }), [...ascending].reverse());
                assert.deepEqual(await idsOf(repos, { sortBy: "name" }), ascending);
            }));

        void test("R15: countByUser, findAllByUser y existsByAccount reflejan lo guardado", () =>
            withRepos(async (repos) => {
                const repository = repos.recurringPaymentRepository;
                const account = await newAccount(repos);
                const free = await newAccount(repos);
                const foreign = await newAccount(repos, OTHER_USER_ID);
                await repository.save(newPayment(account.id, { minute: 1 }));
                await repository.save(newPayment(account.id, { minute: 2 }));
                await repository.save(newPayment(foreign.id, { userId: OTHER_USER_ID }));
                assert.equal(await repository.countByUser(DEMO_USER_ID), 2);
                assert.equal((await repository.findAllByUser(DEMO_USER_ID)).length, 2);
                assert.equal(await repository.existsByAccount(account.id), true);
                assert.equal(await repository.existsByAccount(free.id), false);
                assert.equal(await repository.existsByAccount(randomUUID()), false);
            }));

        void test("R12: findByIdForUpdate devuelve el pago o null y lockOwner no falla", () =>
            withRepos(async (repos) => {
                const account = await newAccount(repos);
                const payment = newPayment(account.id);
                await repos.recurringPaymentRepository.save(payment);
                await repos.unitOfWork.run(async () => {
                    await repos.recurringPaymentRepository.lockOwner(DEMO_USER_ID);
                    assert.equal(
                        (await repos.recurringPaymentRepository.findByIdForUpdate(payment.id))?.id,
                        payment.id,
                    );
                    assert.equal(await repos.recurringPaymentRepository.findByIdForUpdate(randomUUID()), null);
                });
            }));

        void test("R6: findConfirmedOccurrences devuelve solo el rango pedido de los pagos pedidos", () =>
            withRepos(async (repos) => {
                const account = await newAccount(repos);
                const payment = newPayment(account.id);
                const sibling = newPayment(account.id, { minute: 1 });
                await repos.recurringPaymentRepository.save(payment);
                await repos.recurringPaymentRepository.save(sibling);
                const december = confirmation(account.id, payment.id, "2026-12-12");
                const january = confirmation(account.id, payment.id, "2027-01-12");
                const other = confirmation(account.id, sibling.id, "2026-12-12");
                for (const movement of [december, january, other]) await repos.movementRepository.save(movement);

                const found = await repos.recurringPaymentRepository.findConfirmedOccurrences(
                    [payment.id],
                    day("2026-12-01"),
                    day("2027-01-01"),
                );
                assert.equal(found.length, 1);
                assert.equal(found[0].paymentId, payment.id);
                assert.deepEqual(found[0].occurrenceDate, day("2026-12-12"));
                assert.equal(found[0].movement.id, december.id);
                assert.deepEqual(found[0].movement.postedDate, day("2026-12-16"));
                const both = await repos.recurringPaymentRepository.findConfirmedOccurrences(
                    [payment.id, sibling.id],
                    day("2026-12-12"),
                    day("2027-01-13"),
                );
                assert.equal(both.length, 3);
                assert.deepEqual(
                    await repos.recurringPaymentRepository.findConfirmedOccurrences(
                        [],
                        day("2026-12-01"),
                        day("2027-01-01"),
                    ),
                    [],
                );
                assert.deepEqual(
                    await repos.recurringPaymentRepository.findConfirmedOccurrences(
                        [payment.id],
                        day("2026-12-12"),
                        day("2026-12-12"),
                    ),
                    [],
                );
            }));

        void test("R12: una segunda confirmacion de la misma ocurrencia se rechaza como unicidad", () =>
            withRepos(async (repos) => {
                const account = await newAccount(repos);
                const payment = newPayment(account.id);
                await repos.recurringPaymentRepository.save(payment);
                await repos.movementRepository.save(confirmation(account.id, payment.id, "2026-12-12"));
                await assert.rejects(
                    () => repos.movementRepository.save(confirmation(account.id, payment.id, "2026-12-12")),
                    UniqueConstraintViolationError,
                );
                await repos.movementRepository.save(confirmation(account.id, payment.id, "2027-01-12"));
            }));

        void test("R4: delete desvincula los movimientos y los conserva", () =>
            withRepos(async (repos) => {
                const account = await newAccount(repos);
                const payment = newPayment(account.id);
                await repos.recurringPaymentRepository.save(payment);
                const movement = confirmation(account.id, payment.id, "2026-12-12");
                await repos.movementRepository.save(movement);
                await repos.recurringPaymentRepository.delete(payment.id);
                assert.equal(await repos.recurringPaymentRepository.findById(payment.id), null);
                const kept = await repos.movementRepository.findById(movement.id);
                assert.ok(kept);
                assert.equal(kept.recurringPaymentId, null);
                assert.equal(kept.occurrenceDate, null);
                assert.deepEqual(kept.postedDate, day("2026-12-16"));
                assert.equal(kept.amount.amountInCents, 59900);
                await repos.recurringPaymentRepository.delete(payment.id);
            }));

        void test("R11: los movimientos del vinculo se leen por pago y borrar uno libera la ocurrencia", () =>
            withRepos(async (repos) => {
                const account = await newAccount(repos);
                const payment = newPayment(account.id);
                await repos.recurringPaymentRepository.save(payment);
                const movement = confirmation(account.id, payment.id, "2026-12-12");
                await repos.movementRepository.save(movement);
                assert.deepEqual(
                    (await repos.movementRepository.findByRecurringPayment(payment.id)).map((item) => item.id),
                    [movement.id],
                );
                await repos.movementRepository.delete(movement.id);
                assert.deepEqual(await repos.movementRepository.findByRecurringPayment(payment.id), []);
                await repos.movementRepository.save(confirmation(account.id, payment.id, "2026-12-12"));
            }));
    });
}
