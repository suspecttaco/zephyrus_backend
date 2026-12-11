import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { noopDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import type { RequestContext } from "../../src/application/request-context.js";
import { ConfirmRecurringPayment } from "../../src/application/use-cases/recurring-payments/confirm-recurring-payment.js";
import { CreateRecurringPayment } from "../../src/application/use-cases/recurring-payments/create-recurring-payment.js";
import type { RecurringPaymentInput } from "../../src/application/use-cases/recurring-payments/create-recurring-payment.js";
import { DeleteAccount } from "../../src/application/use-cases/delete-account.js";
import { UpdateRecurringPayment } from "../../src/application/use-cases/recurring-payments/update-recurring-payment.js";
import { DeleteRecurringPayment } from "../../src/application/use-cases/recurring-payments/delete-recurring-payment.js";
import { MAX_RECURRING_PAYMENTS_PER_USER } from "../../src/application/use-cases/recurring-payments/recurring-payment-rules.js";
import { RegisterMovement } from "../../src/application/use-cases/register-movement.js";
import type { CivilDate } from "../../src/domain/civil-date.js";
import { Account } from "../../src/domain/entities/account.js";
import { RecurringPayment } from "../../src/domain/entities/recurring-payment.js";
import { AccountType, MovementType, RecurringFrequency } from "../../src/domain/enums.js";
import { BusinessConflictError, NegativeBalanceError, NotFoundError } from "../../src/domain/errors.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const ctx = (ownerUserId: string): RequestContext => ({ ownerUserId });
// Mediodia en la zona de negocio: hoy es 2026-12-12 sin importar cuando corra la prueba.
const NOW = new Date("2026-12-12T18:00:00.000Z");
const day = (month: number, date: number): CivilDate => ({ year: 2026, month, day: date });
const AMOUNT = 59900;

const fulfilled = <T>(results: PromiseSettledResult<T>[]): T[] =>
    results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));

const rejected = (results: PromiseSettledResult<unknown>[]): unknown[] =>
    results.flatMap((result): unknown[] => (result.status === "rejected" ? [result.reason as unknown] : []));

// El perdedor de una carrera debe recibir un conflicto de negocio, nunca un error de la base.
function assertOnlyConflicts(results: PromiseSettledResult<unknown>[]): void {
    for (const failure of rejected(results)) assert.ok(failure instanceof BusinessConflictError, String(failure));
}

function useCases(repos: ContractRepositories) {
    const register = new RegisterMovement(
        repos.movementRepository,
        repos.accountRepository,
        repos.unitOfWork,
        noopDomainEventRecorder,
    );
    const now = () => NOW;
    return {
        register,
        create: new CreateRecurringPayment(
            repos.recurringPaymentRepository,
            repos.accountRepository,
            repos.unitOfWork,
            noopDomainEventRecorder,
            now,
        ),
        confirm: new ConfirmRecurringPayment(
            repos.recurringPaymentRepository,
            repos.accountRepository,
            register,
            repos.unitOfWork,
            now,
        ),
        update: new UpdateRecurringPayment(
            repos.recurringPaymentRepository,
            repos.accountRepository,
            repos.unitOfWork,
            noopDomainEventRecorder,
            now,
        ),
        deleteAccount: new DeleteAccount(
            repos.accountRepository,
            repos.movementRepository,
            repos.installmentPurchaseRepository,
            repos.unitOfWork,
            noopDomainEventRecorder,
            repos.recurringPaymentRepository,
        ),
        remove: new DeleteRecurringPayment(repos.recurringPaymentRepository, repos.unitOfWork, noopDomainEventRecorder),
    };
}

const input = (accountId: string, extra: Partial<RecurringPaymentInput> = {}): RecurringPaymentInput => ({
    name: "Internet",
    amountInCents: AMOUNT,
    frequency: RecurringFrequency.MONTHLY,
    payDay: 12,
    payMonth: null,
    accountId,
    category: null,
    processingDays: 0,
    startDate: day(9, 1),
    ...extra,
});

export function defineRecurringPaymentConcurrencyScenarios(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`recurring payment concurrency: ${label}`, () => {
        async function withRepos(
            funds: number,
            body: (repos: ContractRepositories, accountId: string) => Promise<void>,
        ): Promise<void> {
            const backend = await createBackend();
            try {
                const { repos } = backend;
                const account = Account.create({
                    id: crypto.randomUUID(),
                    userId: DEMO_USER_ID,
                    name: "Debito",
                    type: AccountType.DEBIT,
                });
                await repos.accountRepository.save(account);
                if (funds > 0) {
                    await useCases(repos).register.execute({
                        accountId: account.id,
                        type: MovementType.INCOME,
                        amountInCents: funds,
                        description: "Saldo",
                        context: ctx(DEMO_USER_ID),
                        date: new Date("2026-12-01T18:00:00.000Z"),
                    });
                }
                await body(repos, account.id);
            } finally {
                await backend.dispose();
            }
        }

        const balanceOf = async (repos: ContractRepositories, accountId: string): Promise<number> =>
            (await repos.accountRepository.findById(accountId))?.currentBalance.amountInCents ?? Number.NaN;

        void test("R7: diez confirmaciones simultaneas de la misma ocurrencia dan un exito, un movimiento y un solo cargo", () =>
            withRepos(1_000_000, async (repos, accountId) => {
                const { create, confirm } = useCases(repos);
                const { payment } = await create.execute({ context: ctx(DEMO_USER_ID), payment: input(accountId) });
                const results = await Promise.allSettled(
                    Array.from({ length: 10 }, () =>
                        confirm.execute({
                            context: ctx(DEMO_USER_ID),
                            paymentId: payment.id,
                            occurrenceDate: day(12, 12),
                        }),
                    ),
                );
                assert.equal(fulfilled(results).length, 1);
                assertOnlyConflicts(results);
                assert.equal((await repos.movementRepository.findByRecurringPayment(payment.id)).length, 1);
                assert.equal(await balanceOf(repos, accountId), 1_000_000 - AMOUNT);
            }));

        void test("R14: cuatro ocurrencias distintas a la vez con saldo para dos confirman exactamente dos y el saldo nunca es negativo", () =>
            withRepos(2 * AMOUNT + 100, async (repos, accountId) => {
                const { create, confirm } = useCases(repos);
                const { payment } = await create.execute({ context: ctx(DEMO_USER_ID), payment: input(accountId) });
                const results = await Promise.allSettled(
                    [day(9, 12), day(10, 12), day(11, 12), day(12, 12)].map((occurrenceDate) =>
                        confirm.execute({ context: ctx(DEMO_USER_ID), paymentId: payment.id, occurrenceDate }),
                    ),
                );
                assert.equal(fulfilled(results).length, 2);
                for (const failure of rejected(results)) assert.ok(failure instanceof NegativeBalanceError);
                assert.equal((await repos.movementRepository.findByRecurringPayment(payment.id)).length, 2);
                assert.equal(await balanceOf(repos, accountId), 100);
            }));

        void test("R4: confirmar y borrar el mismo pago a la vez deja un estado coherente, sin movimientos huerfanos ni doble cargo", () =>
            withRepos(1_000_000, async (repos, accountId) => {
                const { create, confirm, remove } = useCases(repos);
                const { payment } = await create.execute({ context: ctx(DEMO_USER_ID), payment: input(accountId) });
                const [confirmed, removed] = await Promise.allSettled([
                    confirm.execute({ context: ctx(DEMO_USER_ID), paymentId: payment.id, occurrenceDate: day(12, 12) }),
                    remove.execute({ context: ctx(DEMO_USER_ID), paymentId: payment.id }),
                ]);
                assert.equal(removed.status, "fulfilled");
                assert.equal(await repos.recurringPaymentRepository.findById(payment.id), null);
                assert.deepEqual(await repos.movementRepository.findByRecurringPayment(payment.id), []);
                if (confirmed.status === "fulfilled") {
                    assert.equal(await balanceOf(repos, accountId), 1_000_000 - AMOUNT);
                } else {
                    assert.ok(confirmed.reason instanceof NotFoundError, String(confirmed.reason));
                    assert.equal(await balanceOf(repos, accountId), 1_000_000);
                }
            }));

        void test("R12: confirmar y un gasto que agota el saldo a la vez dejan exactamente un cargo y nunca saldo negativo", () =>
            withRepos(AMOUNT + 100, async (repos, accountId) => {
                const { create, confirm, register } = useCases(repos);
                const { payment } = await create.execute({ context: ctx(DEMO_USER_ID), payment: input(accountId) });
                const results = await Promise.allSettled([
                    confirm.execute({ context: ctx(DEMO_USER_ID), paymentId: payment.id, occurrenceDate: day(12, 12) }),
                    register.execute({
                        accountId,
                        type: MovementType.EXPENSE,
                        amountInCents: AMOUNT,
                        description: "Gasto",
                        context: ctx(DEMO_USER_ID),
                    }),
                ]);
                assert.equal(fulfilled<unknown>(results).length, 1);
                for (const failure of rejected(results)) assert.ok(failure instanceof NegativeBalanceError);
                assert.equal(await balanceOf(repos, accountId), 100);
            }));

        void test("R12: confirmar y cambiar la cuenta de cargo a la vez cobran una sola cuenta y vinculan un solo movimiento", () =>
            withRepos(1_000_000, async (repos, accountId) => {
                const { create, confirm, update } = useCases(repos);
                const other = Account.create({
                    id: crypto.randomUUID(),
                    userId: DEMO_USER_ID,
                    name: "Otra",
                    type: AccountType.DEBIT,
                });
                await repos.accountRepository.save(other);
                await useCases(repos).register.execute({
                    accountId: other.id,
                    type: MovementType.INCOME,
                    amountInCents: 1_000_000,
                    description: "Saldo",
                    context: ctx(DEMO_USER_ID),
                    date: new Date("2026-12-01T18:00:00.000Z"),
                });
                const { payment } = await create.execute({ context: ctx(DEMO_USER_ID), payment: input(accountId) });
                const [confirmed, edited] = await Promise.allSettled([
                    confirm.execute({ context: ctx(DEMO_USER_ID), paymentId: payment.id, occurrenceDate: day(12, 12) }),
                    update.execute({
                        context: ctx(DEMO_USER_ID),
                        paymentId: payment.id,
                        payment: input(other.id, { name: "Fibra" }),
                    }),
                ]);
                assert.equal(confirmed.status, "fulfilled");
                assert.equal(edited.status, "fulfilled");
                const charged = (await balanceOf(repos, accountId)) + (await balanceOf(repos, other.id));
                assert.equal(charged, 2_000_000 - AMOUNT);
                const linked = await repos.movementRepository.findByRecurringPayment(payment.id);
                assert.equal(linked.length, 1);
                assert.ok([accountId, other.id].includes(linked[0].accountId));
            }));

        void test("R14: borrar la cuenta de cargo mientras se confirma deja un 409 y el cargo intacto", () =>
            withRepos(1_000_000, async (repos, accountId) => {
                const { create, confirm, deleteAccount } = useCases(repos);
                const { payment } = await create.execute({ context: ctx(DEMO_USER_ID), payment: input(accountId) });
                const results = await Promise.allSettled([
                    confirm.execute({ context: ctx(DEMO_USER_ID), paymentId: payment.id, occurrenceDate: day(12, 12) }),
                    deleteAccount.execute({ accountId, context: ctx(DEMO_USER_ID) }),
                ]);
                assert.equal(results[0].status, "fulfilled");
                assert.ok(results[1].status === "rejected" && results[1].reason instanceof BusinessConflictError);
                assert.equal(await balanceOf(repos, accountId), 1_000_000 - AMOUNT);
                assert.equal((await repos.movementRepository.findByRecurringPayment(payment.id)).length, 1);
            }));

        void test("R1: con 95 pagos, diez altas simultaneas aceptan exactamente cinco y nunca pasan de 100", () =>
            withRepos(0, async (repos, accountId) => {
                const { create } = useCases(repos);
                for (let index = 0; index < MAX_RECURRING_PAYMENTS_PER_USER - 5; index += 1) {
                    await repos.recurringPaymentRepository.save(
                        RecurringPayment.create({
                            id: crypto.randomUUID(),
                            userId: DEMO_USER_ID,
                            name: `Seed ${String(index)}`,
                            amountInCents: 100,
                            frequency: RecurringFrequency.MONTHLY,
                            payDay: 5,
                            payMonth: null,
                            startDate: day(9, 1),
                            accountId,
                            category: null,
                            processingDays: 0,
                        }),
                    );
                }
                const results = await Promise.allSettled(
                    Array.from({ length: 10 }, (_, index) =>
                        create.execute({
                            context: ctx(DEMO_USER_ID),
                            payment: input(accountId, { name: `Nuevo ${String(index)}` }),
                        }),
                    ),
                );
                assert.equal(fulfilled(results).length, 5);
                assertOnlyConflicts(results);
                assert.equal(
                    await repos.recurringPaymentRepository.countByUser(DEMO_USER_ID),
                    MAX_RECURRING_PAYMENTS_PER_USER,
                );
            }));

        void test("R1: dos usuarios dan de alta pagos a la vez sin afectarse", () =>
            withRepos(0, async (repos, accountId) => {
                const { create } = useCases(repos);
                const other = Account.create({
                    id: crypto.randomUUID(),
                    userId: OTHER_USER_ID,
                    name: "Otra",
                    type: AccountType.DEBIT,
                });
                await repos.accountRepository.save(other);
                const results = await Promise.allSettled([
                    create.execute({ context: ctx(DEMO_USER_ID), payment: input(accountId) }),
                    create.execute({ context: ctx(OTHER_USER_ID), payment: input(other.id) }),
                ]);
                assert.equal(fulfilled(results).length, 2);
                assert.equal(await repos.recurringPaymentRepository.countByUser(OTHER_USER_ID), 1);
            }));
    });
}
