import { randomUUID } from "node:crypto";
import { InvalidInstallmentPurchaseError } from "../../src/domain/errors.js";
import { DomainEventBus } from "../../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import type { AuthenticatedContext } from "../../src/application/request-context.js";
import { AdvanceInstallments } from "../../src/application/use-cases/advance-installments.js";
import { ChargeInstallment } from "../../src/application/use-cases/installment-purchases/charge-installment.js";
import { CancelInstallmentPurchase } from "../../src/application/use-cases/cancel-installment-purchase.js";
import { DeleteAccount } from "../../src/application/use-cases/delete-account.js";
import { PayInstallment } from "../../src/application/use-cases/pay-installment.js";
import { AdvanceInstallmentsForOwner } from "../../src/application/use-cases/installment-purchases/advance-installments-for-owner.js";
import { CreateInstallmentPurchaseForOwner } from "../../src/application/use-cases/installment-purchases/create-installment-purchase-for-owner.js";
import { GetInstallmentPurchase } from "../../src/application/use-cases/installment-purchases/get-installment-purchase.js";
import { ListInstallmentPurchases } from "../../src/application/use-cases/installment-purchases/list-installment-purchases.js";
import { PayInstallmentForOwner } from "../../src/application/use-cases/installment-purchases/pay-installment-for-owner.js";
import { Account } from "../../src/domain/entities/account.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { User } from "../../src/domain/entities/user.js";
import { AccountType, PurchaseCycle, UserRole } from "../../src/domain/enums.js";
import type { IAccountRepository } from "../../src/domain/repositories/account-repository.js";
import type { IEventRepository } from "../../src/domain/repositories/event-repository.js";
import type { IInstallmentPurchaseRepository } from "../../src/domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../../src/domain/repositories/movement-repository.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import type { ContractRepositories } from "../contracts/repository-contract.js";
import { addDays } from "../../src/domain/civil-date.js";
import { todayIn } from "../../src/application/business-date.js";
import { DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import { ChargeNextInstallment } from "./charge-next-installment.js";
import { around } from "./loan-world.js";
import { DEFAULT_TIME_ZONE } from "../../src/domain/time-zone-catalog.js";

export { around };

export const OWNER_ID = DEMO_USER_ID;
export const STRANGER_ID = OTHER_USER_ID;
export const GLOBAL_ADMIN_ID = "66666666-6666-4666-8666-666666666666";

export const ctx = (ownerUserId: string, role: UserRole = UserRole.MEMBER): AuthenticatedContext => ({
    ownerUserId,
    role,
});

export interface InstallmentWorldWraps {
    purchases?: (inner: IInstallmentPurchaseRepository) => IInstallmentPurchaseRepository;
    accounts?: (inner: IAccountRepository) => IAccountRepository;
    movements?: (inner: IMovementRepository) => IMovementRepository;
    events?: (inner: IEventRepository) => IEventRepository;
}

export async function installmentWorld(wraps: InstallmentWorldWraps = {}) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return installmentWorldOn(repos, wraps);
}

// Sobre cualquier respaldo que ya tenga los datos base (memoria o PostgreSQL con `seedFixtures`).
export async function installmentWorldOn(repos: ContractRepositories, wraps: InstallmentWorldWraps = {}) {
    await repos.userRepository.save(
        User.create({
            id: GLOBAL_ADMIN_ID,
            email: "global-admin@example.test",
            passwordHash: "opaque-hash",
            name: "Admin",
        }),
    );
    const purchases = wraps.purchases
        ? wraps.purchases(repos.installmentPurchaseRepository)
        : repos.installmentPurchaseRepository;
    const accounts = wraps.accounts ? wraps.accounts(repos.accountRepository) : repos.accountRepository;
    const movements = wraps.movements ? wraps.movements(repos.movementRepository) : repos.movementRepository;
    const eventRepository = wraps.events ? wraps.events(repos.eventRepository) : repos.eventRepository;
    const domainEvents = new TransactionalDomainEventRecorder({
        events: eventRepository,
        unitOfWork: repos.unitOfWork,
        bus: new DomainEventBus(),
    });
    let fixedNow = new Date("2026-12-11T18:00:00Z");
    const now = (): Date => fixedNow;
    const payBase = new PayInstallment(purchases);
    const advanceBase = new AdvanceInstallments(purchases, movements, accounts, repos.unitOfWork, domainEvents, now);
    const createUseCase = new CreateInstallmentPurchaseForOwner(
        purchases,
        accounts,
        movements,
        repos.unitOfWork,
        domainEvents,
        now,
    );
    const chargeUseCase = new ChargeInstallment(purchases, movements, accounts, repos.unitOfWork, domainEvents);
    const payUseCase = new PayInstallmentForOwner(purchases, accounts, payBase);
    const advanceUseCase = new AdvanceInstallmentsForOwner(purchases, accounts, advanceBase, repos.unitOfWork);
    const getUseCase = new GetInstallmentPurchase(purchases, accounts);
    const listUseCase = new ListInstallmentPurchases(purchases, accounts);
    const deleteUseCase = new DeleteAccount(accounts, movements, purchases, repos.unitOfWork, domainEvents);
    const cancelUseCase = new CancelInstallmentPurchase(
        purchases,
        movements,
        accounts,
        repos.unitOfWork,
        domainEvents,
        now,
    );

    async function account(
        userId: string,
        type: AccountType = AccountType.CREDIT,
        creditLimitInCents = 1_000_000,
    ): Promise<Account> {
        const created = Account.create({
            id: randomUUID(),
            userId,
            name: "Cuenta",
            type,
            creditLimitInCents: type === AccountType.CREDIT ? creditLimitInCents : undefined,
            cutOffDay: type === AccountType.CREDIT ? 15 : undefined,
        });
        await repos.accountRepository.save(created);
        return created;
    }

    async function seedPurchase(
        accountId: string,
        // due: la primera mensualidad ya esta vencida; sin el, cae en el corte siguiente.
        overrides: Partial<{ totalInstallments: number; monthlyPaymentInCents: number; due: boolean }> = {},
    ): Promise<InstallmentPurchase> {
        const totalInstallments = overrides.totalInstallments ?? 6;
        const monthlyPaymentInCents = overrides.monthlyPaymentInCents ?? 1_000;
        const card = await repos.accountRepository.findById(accountId);
        const today = addDays(todayIn(now(), DEFAULT_TIME_ZONE), -1);
        const purchase = InstallmentPurchase.create({
            id: randomUUID(),
            accountId,
            description: "Laptop",
            totalAmountInCents: monthlyPaymentInCents * totalInstallments,
            totalInstallments,
            monthlyPaymentInCents,
            schedule: {
                chargeDay: card?.cutOffDay ?? today.day,
                today,
                cycle: overrides.due ? PurchaseCycle.NEXT : null,
            },
        });
        if (card?.type === AccountType.CREDIT) {
            card.reserveCredit(purchase.remainingDebt);
            await repos.accountRepository.save(card);
        }
        await repos.installmentPurchaseRepository.save(purchase);
        return purchase;
    }

    const create = (
        context: AuthenticatedContext,
        accountId: string,
        overrides: Partial<Parameters<CreateInstallmentPurchaseForOwner["execute"]>[0]> = {},
    ): Promise<InstallmentPurchase> =>
        createUseCase.execute({
            context,
            accountId,
            description: "Laptop",
            totalAmountInCents: 6_000,
            totalInstallments: 6,
            monthlyPaymentInCents: 1_000,
            ...overrides,
        });

    const events = async () =>
        (await repos.eventRepository.search({ page: 1, limit: 100, order: "asc", visibility: { kind: "all" } })).items;

    // Todo lo que una operacion rechazada debe dejar intacto.
    async function state(accountId: string) {
        return {
            purchases: (await repos.installmentPurchaseRepository.findByAccount(accountId)).map((purchase) => ({
                id: purchase.id,
                paid: purchase.paidInstallments,
                advanced: purchase.advancedInstallments,
                active: purchase.isActive,
            })),
            balance: (await repos.accountRepository.findById(accountId))?.currentBalance.amountInCents,
            movements: (await repos.movementRepository.findByAccount(accountId)).length,
            events: (await events()).length,
        };
    }

    // Ejecuta el cargo del siguiente número; si no hay nada vencido lo rechaza como lo haría una operación manual.
    async function chargeDue(purchaseId: string) {
        const seen = await repos.installmentPurchaseRepository.findById(purchaseId);
        if (!seen?.isActive) throw new InvalidInstallmentPurchaseError("purchase is not active");
        const number = seen.paidInstallments + 1;
        const { charged } = await chargeUseCase.execute({ purchaseId, installmentNumber: number, now: now() });
        if (charged === 0) throw new InvalidInstallmentPurchaseError("nothing to charge");
        const purchase = await repos.installmentPurchaseRepository.findById(purchaseId);
        const movement = (await repos.movementRepository.findByAccount(seen.accountId)).find(
            (row) => row.installmentPurchaseId === purchaseId && row.installmentNumber === number,
        );
        if (!purchase || !movement) throw new Error("the charge is missing");
        return { purchase, movement };
    }

    return {
        repos,
        create,
        chargeDue,
        // Cobra la mensualidad siguiente en su fecha programada, aunque aun no haya llegado.
        chargeNext: (purchaseId: string) =>
            new ChargeNextInstallment(purchases, movements, accounts, repos.unitOfWork, domainEvents).execute({
                purchaseId,
            }),
        pay: (context: AuthenticatedContext, purchaseId: string) => payUseCase.execute({ context, purchaseId }),
        advance: (context: AuthenticatedContext, purchaseId: string, input: number | { amountInCents: number }) =>
            advanceUseCase.execute(
                typeof input === "number" ? { context, purchaseId, count: input } : { context, purchaseId, ...input },
            ),
        get: (context: AuthenticatedContext, purchaseId: string) => getUseCase.execute({ context, purchaseId }),
        list: (
            context: AuthenticatedContext,
            input: Omit<Parameters<ListInstallmentPurchases["execute"]>[0], "context">,
        ) => listUseCase.execute({ context, ...input }),
        charge: (purchaseId: string, installmentNumber: number, at: Date = now()) =>
            chargeUseCase.execute({ purchaseId, installmentNumber, now: at }),
        cancel: (context: AuthenticatedContext, purchaseId: string) => cancelUseCase.execute({ context, purchaseId }),
        deleteAccount: (context: AuthenticatedContext, accountId: string) =>
            deleteUseCase.execute({ context, accountId }),
        account,
        seedPurchase,
        setNow: (date: Date): void => {
            fixedNow = date;
        },
        now,
        events,
        state,
        newId: randomUUID,
    };
}

export type InstallmentWorld = Awaited<ReturnType<typeof installmentWorld>>;
