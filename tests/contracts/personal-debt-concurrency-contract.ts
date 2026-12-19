import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { noopDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import type { DomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import { createChargeInstallment } from "../../src/application/installment-charge-wiring.js";
import { DomainEventType } from "../../src/domain/domain-event-types.js";
import { DebtCollection } from "../../src/domain/entities/debt-collection.js";
import { PersonalDebt } from "../../src/domain/entities/personal-debt.js";
import { MAX_COLLECTIONS_PER_DEBT, MAX_OPEN_DEBTS } from "../../src/application/use-cases/personal-debts/debt-rules.js";
import type { RequestContext } from "../../src/application/request-context.js";
import { RegisterMovement } from "../../src/application/use-cases/register-movement.js";
import { CancelPersonalDebt } from "../../src/application/use-cases/personal-debts/cancel-personal-debt.js";
import { CreatePersonalDebt } from "../../src/application/use-cases/personal-debts/create-personal-debt.js";
import { RecordCollectionIncome } from "../../src/application/use-cases/personal-debts/record-collection-income.js";
import { RegisterDebtCollection } from "../../src/application/use-cases/personal-debts/register-debt-collection.js";
import { BusinessConflictError } from "../../src/domain/errors.js";
import { MovementType, PersonalDebtOrigin, PersonalDebtStatus } from "../../src/domain/enums.js";
import { DEMO_USER_ID } from "./fixtures.js";
import { seedWorld } from "./personal-debt-repository-contract.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";
import { fixedTimeZoneResolver } from "../../src/application/time-zone-resolver.js";

const ctx: RequestContext = { ownerUserId: DEMO_USER_ID };

const outcome = (results: PromiseSettledResult<unknown>[]) => ({
    ok: results.filter((result) => result.status === "fulfilled").length,
    failures: results.flatMap((result): unknown[] => (result.status === "rejected" ? [result.reason as unknown] : [])),
});

function useCases(repos: ContractRepositories, recorder: DomainEventRecorder = noopDomainEventRecorder) {
    const register = new RegisterMovement(
        repos.movementRepository,
        repos.accountRepository,
        repos.unitOfWork,
        recorder,
    );
    return {
        register,
        create: new CreatePersonalDebt(
            repos.personalDebtRepository,
            repos.contactRepository,
            repos.accountRepository,
            repos.movementRepository,
            repos.installmentPurchaseRepository,
            register,
            repos.unitOfWork,
            recorder,
        ),
        collect: new RegisterDebtCollection(
            repos.personalDebtRepository,
            repos.debtCollectionRepository,
            repos.contactRepository,
            repos.accountRepository,
            repos.movementRepository,
            new RecordCollectionIncome(register),
            repos.unitOfWork,
            recorder,
        ),
        cancel: new CancelPersonalDebt(repos.personalDebtRepository, repos.unitOfWork, recorder),
    };
}

// Cada escenario afirma invariantes que no dependen del orden de llegada.
export function definePersonalDebtConcurrencyScenarios(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`personal debt concurrency: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        async function fundedDebt(repos: ContractRepositories, debtInCents = 500) {
            const world = await seedWorld(repos);
            const income = await useCases(repos).register.execute({
                accountId: world.account.id,
                type: MovementType.INCOME,
                amountInCents: 10_000,
                description: "Saldo",
                context: ctx,
            });
            assert.ok(income);
            const movement = await world.expense(5_000);
            const debt = world.debtOn(movement.id, { amountInCents: debtInCents });
            await repos.personalDebtRepository.save(debt);
            return { world, debt };
        }

        void test("R13: diez cobros simultaneos que exceden lo adeudado: se aplican solo los que caben y el resto recibe 409", () =>
            withRepos(async (repos) => {
                const { world, debt } = await fundedDebt(repos);
                const { collect } = useCases(repos);
                const results = await Promise.allSettled(
                    Array.from({ length: 10 }, () =>
                        collect.execute({
                            context: ctx,
                            debtId: debt.id,
                            amountInCents: 120,
                            accountId: world.account.id,
                        }),
                    ),
                );
                const { ok, failures } = outcome(results);
                assert.equal(ok, 4);
                for (const failure of failures) assert.ok(failure instanceof BusinessConflictError, String(failure));
                const stored = await repos.personalDebtRepository.findById(debt.id);
                assert.equal(stored?.collectedInCents, 480);
                assert.equal(await repos.debtCollectionRepository.countByDebt(debt.id), 4);
            }));

        void test("R13: cobro y anulacion simultaneos: exactamente uno gana y nunca queda anulada con cobros", () =>
            withRepos(async (repos) => {
                const { world, debt } = await fundedDebt(repos);
                const { collect, cancel } = useCases(repos);
                const results = await Promise.allSettled([
                    collect.execute({ context: ctx, debtId: debt.id, amountInCents: 100, accountId: world.account.id }),
                    cancel.execute({ context: ctx, debtId: debt.id }),
                ]);
                const { ok, failures } = outcome(results);
                assert.equal(ok, 1);
                for (const failure of failures) assert.ok(failure instanceof BusinessConflictError, String(failure));
                const stored = await repos.personalDebtRepository.findById(debt.id);
                assert.ok(stored);
                if (stored.status === PersonalDebtStatus.CANCELLED) assert.equal(stored.collectedInCents, 0);
                else assert.equal(stored.collectedInCents, 100);
            }));

        void test("R14: la misma clave de idempotencia en paralelo produce un solo cobro", () =>
            withRepos(async (repos) => {
                const { world, debt } = await fundedDebt(repos);
                const { collect } = useCases(repos);
                const results = await Promise.allSettled(
                    Array.from({ length: 5 }, () =>
                        collect.execute({
                            context: ctx,
                            debtId: debt.id,
                            amountInCents: 100,
                            accountId: world.account.id,
                            idempotencyKey: "clave-paralela-1",
                        }),
                    ),
                );
                const { ok, failures } = outcome(results);
                assert.deepEqual(failures, []);
                assert.equal(ok, 5);
                assert.equal(await repos.debtCollectionRepository.countByDebt(debt.id), 1);
                assert.equal((await repos.personalDebtRepository.findById(debt.id))?.collectedInCents, 100);
            }));

        void test("R13/R25: dos prestamos simultaneos que exceden el saldo: uno solo se aplica", () =>
            withRepos(async (repos) => {
                const world = await seedWorld(repos);
                const { register, create } = useCases(repos);
                await register.execute({
                    accountId: world.account.id,
                    type: MovementType.INCOME,
                    amountInCents: 500,
                    description: "Saldo",
                    context: ctx,
                });
                const results = await Promise.allSettled(
                    Array.from({ length: 2 }, () =>
                        create.execute({
                            context: ctx,
                            contactId: world.contact.id,
                            concept: "Prestamo",
                            amountInCents: 400,
                            source: { type: "CASH_LOAN", accountId: world.account.id },
                        }),
                    ),
                );
                assert.equal(outcome(results).ok, 1);
                assert.equal(await repos.personalDebtRepository.countOpenByCreditor(DEMO_USER_ID), 1);
                const account = await repos.accountRepository.findById(world.account.id);
                assert.equal(account?.currentBalance.amountInCents, 100);
            }));

        const failingOn = (type: DomainEventType): DomainEventRecorder => ({
            record: (draft) =>
                draft.type === type
                    ? Promise.reject(new Error("fallo inyectado"))
                    : noopDomainEventRecorder.record(draft),
        });

        const balanceOf = async (repos: ContractRepositories, accountId: string): Promise<number> =>
            (await repos.accountRepository.findById(accountId))?.currentBalance.amountInCents ?? Number.NaN;

        void test("R21/R13: con 499 deudas abiertas, cinco altas simultaneas dan exactamente un exito y el limite de 500 se respeta", () =>
            withRepos(async (repos) => {
                const world = await seedWorld(repos);
                const movement = await world.expense(5_000);
                for (let index = 0; index < MAX_OPEN_DEBTS - 1; index += 1) {
                    await repos.personalDebtRepository.save(world.debtOn(movement.id, { amountInCents: 1 }));
                }
                const { create } = useCases(repos);
                const results = await Promise.allSettled(
                    Array.from({ length: 5 }, () =>
                        create.execute({
                            context: ctx,
                            contactId: world.contact.id,
                            concept: "Limite",
                            amountInCents: 1,
                            source: { type: "MOVEMENT", movementId: movement.id },
                        }),
                    ),
                );
                const { ok, failures } = outcome(results);
                assert.equal(ok, 1);
                for (const failure of failures) assert.ok(failure instanceof BusinessConflictError, String(failure));
                assert.equal(await repos.personalDebtRepository.countOpenByCreditor(DEMO_USER_ID), MAX_OPEN_DEBTS);
            }));

        void test("R21/R13: con 199 cobros, cinco cobros simultaneos dan exactamente un exito y el limite de 200 se respeta", () =>
            withRepos(async (repos) => {
                const { world, debt } = await fundedDebt(repos, 5_000);
                for (let index = 0; index < MAX_COLLECTIONS_PER_DEBT - 1; index += 1) {
                    await repos.debtCollectionRepository.save(
                        DebtCollection.create({
                            id: crypto.randomUUID(),
                            debtId: debt.id,
                            amountInCents: 1,
                            accountId: world.account.id,
                        }),
                    );
                }
                const { collect } = useCases(repos);
                const results = await Promise.allSettled(
                    Array.from({ length: 5 }, () =>
                        collect.execute({
                            context: ctx,
                            debtId: debt.id,
                            amountInCents: 1,
                            accountId: world.account.id,
                        }),
                    ),
                );
                const { ok, failures } = outcome(results);
                assert.equal(ok, 1);
                for (const failure of failures) assert.ok(failure instanceof BusinessConflictError, String(failure));
                assert.equal(await repos.debtCollectionRepository.countByDebt(debt.id), MAX_COLLECTIONS_PER_DEBT);
            }));

        void test("R13/R18: cobros y cargos de la compra a plazos simultaneos terminan sin interbloqueo ni error y con la deuda coherente, en cinco rondas", () =>
            withRepos(async (repos) => {
                for (let round = 0; round < 5; round += 1) await chargeAgainstCollections(repos);
            }));

        async function chargeAgainstCollections(repos: ContractRepositories): Promise<void> {
            {
                const world = await seedWorld(repos);
                const { register, collect } = useCases(repos);
                await register.execute({
                    accountId: world.account.id,
                    type: MovementType.INCOME,
                    amountInCents: 10_000,
                    description: "Saldo",
                    context: ctx,
                });
                const card = (await repos.accountRepository.findById(world.card.id))?.clone();
                assert.ok(card);
                card.reserveCredit(world.purchase.remainingDebt);
                await repos.accountRepository.save(card);
                const debt = PersonalDebt.create({
                    id: crypto.randomUUID(),
                    creditorUserId: DEMO_USER_ID,
                    contactId: world.contact.id,
                    concept: "Laptop",
                    amountInCents: 1_000,
                    origin: PersonalDebtOrigin.INSTALLMENT_PURCHASE,
                    purchaseId: world.purchase.id,
                    creditorAccountId: world.card.id,
                    date: new Date(),
                    installmentCount: 10,
                });
                await repos.personalDebtRepository.save(debt);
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
                const due = (await repos.installmentPurchaseRepository.findById(world.purchase.id))?.nextChargeDate;
                assert.ok(due);
                const now = new Date(Date.UTC(due.year, due.month - 1, due.day, 12));
                const results = await Promise.allSettled([
                    charge.execute({ purchaseId: world.purchase.id, installmentNumber: 1, now }),
                    ...Array.from({ length: 4 }, () =>
                        collect.execute({
                            context: ctx,
                            debtId: debt.id,
                            amountInCents: 10,
                            accountId: world.account.id,
                        }),
                    ),
                ]);
                const { ok, failures } = outcome(results);
                assert.deepEqual(failures, []);
                assert.equal(ok, 5);
                const stored = await repos.personalDebtRepository.findById(debt.id);
                assert.ok(stored);
                assert.equal(stored.collectedInCents, 40);
                assert.equal(stored.chargedInstallments, 1);
            }
        }

        void test("R2: un fallo inyectado tras guardar el gasto nuevo y la deuda revierte saldo, movimientos y deuda", () =>
            withRepos(async (repos) => {
                const world = await seedWorld(repos);
                await useCases(repos).register.execute({
                    accountId: world.account.id,
                    type: MovementType.INCOME,
                    amountInCents: 1_000,
                    description: "Saldo",
                    context: ctx,
                });
                const before = await repos.movementRepository.findByAccount(world.account.id);
                const failing = useCases(repos, failingOn(DomainEventType.PERSONAL_DEBT_CREATED));
                await assert.rejects(
                    failing.create.execute({
                        context: ctx,
                        contactId: world.contact.id,
                        concept: "Cena",
                        amountInCents: 100,
                        source: {
                            type: "NEW_EXPENSE",
                            accountId: world.account.id,
                            spentInCents: 200,
                            description: "Cena",
                        },
                    }),
                    /fallo inyectado/,
                );
                assert.equal(await balanceOf(repos, world.account.id), 1_000);
                assert.equal((await repos.movementRepository.findByAccount(world.account.id)).length, before.length);
                assert.equal(await repos.personalDebtRepository.countOpenByCreditor(DEMO_USER_ID), 0);
            }));

        void test("R25: un fallo inyectado tras la salida del prestamo revierte la salida y la deuda", () =>
            withRepos(async (repos) => {
                const world = await seedWorld(repos);
                await useCases(repos).register.execute({
                    accountId: world.account.id,
                    type: MovementType.INCOME,
                    amountInCents: 1_000,
                    description: "Saldo",
                    context: ctx,
                });
                const failing = useCases(repos, failingOn(DomainEventType.PERSONAL_DEBT_CREATED));
                await assert.rejects(
                    failing.create.execute({
                        context: ctx,
                        contactId: world.contact.id,
                        concept: "Taxi",
                        amountInCents: 400,
                        source: { type: "CASH_LOAN", accountId: world.account.id },
                    }),
                    /fallo inyectado/,
                );
                assert.equal(await balanceOf(repos, world.account.id), 1_000);
                assert.equal((await repos.movementRepository.findByAccount(world.account.id)).length, 1);
            }));

        void test("R9: un fallo inyectado tras guardar cobro e ingreso revierte cobro, ingreso, saldo y deuda", () =>
            withRepos(async (repos) => {
                const { world, debt } = await fundedDebt(repos);
                const balance = await balanceOf(repos, world.account.id);
                const movements = (await repos.movementRepository.findByAccount(world.account.id)).length;
                await assert.rejects(
                    useCases(repos, failingOn(DomainEventType.PERSONAL_DEBT_COLLECTED)).collect.execute({
                        context: ctx,
                        debtId: debt.id,
                        amountInCents: 100,
                        accountId: world.account.id,
                    }),
                    /fallo inyectado/,
                );
                assert.equal(await balanceOf(repos, world.account.id), balance);
                assert.equal((await repos.movementRepository.findByAccount(world.account.id)).length, movements);
                assert.equal(await repos.debtCollectionRepository.countByDebt(debt.id), 0);
                assert.equal((await repos.personalDebtRepository.findById(debt.id))?.collectedInCents, 0);
            }));

        void test("R2/R5/R9: cada rechazo de negocio deja cero escrituras: exceso, CREDIT, saldo insuficiente, cobro mayor al saldo", () =>
            withRepos(async (repos) => {
                const { world, debt } = await fundedDebt(repos);
                const { create, collect } = useCases(repos);
                const snapshot = async () => ({
                    balance: await balanceOf(repos, world.account.id),
                    movements: (await repos.movementRepository.findByAccount(world.account.id)).length,
                    open: await repos.personalDebtRepository.countOpenByCreditor(DEMO_USER_ID),
                    collections: await repos.debtCollectionRepository.countByDebt(debt.id),
                });
                const before = await snapshot();
                const attempts: Promise<unknown>[] = [
                    create.execute({
                        context: ctx,
                        contactId: world.contact.id,
                        concept: "x",
                        amountInCents: 301,
                        source: {
                            type: "NEW_EXPENSE",
                            accountId: world.account.id,
                            spentInCents: 300,
                            description: "g",
                        },
                    }),
                    create.execute({
                        context: ctx,
                        contactId: world.contact.id,
                        concept: "x",
                        amountInCents: 10,
                        source: { type: "CASH_LOAN", accountId: world.card.id },
                    }),
                    create.execute({
                        context: ctx,
                        contactId: world.contact.id,
                        concept: "x",
                        amountInCents: 10_000_000,
                        source: { type: "CASH_LOAN", accountId: world.account.id },
                    }),
                    collect.execute({ context: ctx, debtId: debt.id, amountInCents: 501, accountId: world.account.id }),
                ];
                for (const settled of await Promise.allSettled(attempts)) assert.equal(settled.status, "rejected");
                assert.deepEqual(await snapshot(), before);
            }));
    });
}
