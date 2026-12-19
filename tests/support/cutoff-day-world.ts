import { randomUUID } from "node:crypto";
import { DomainEventBus } from "../../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import type { AuthenticatedContext } from "../../src/application/request-context.js";
import { PreferencesTimeZoneResolver } from "../../src/application/time-zone-resolver.js";
import { AdvanceInstallments } from "../../src/application/use-cases/advance-installments.js";
import { ChargeInstallment } from "../../src/application/use-cases/installment-purchases/charge-installment.js";
import { CreateInstallmentPurchaseForOwner } from "../../src/application/use-cases/installment-purchases/create-installment-purchase-for-owner.js";
import { ScheduleInstallmentCharges } from "../../src/application/use-cases/installment-purchases/schedule-installment-charges.js";
import { PayInstallment } from "../../src/application/use-cases/pay-installment.js";
import { SyncDebtsForPurchase } from "../../src/application/use-cases/personal-debts/sync-debts-for-purchase.js";
import { Account } from "../../src/domain/entities/account.js";
import { UserPreferences } from "../../src/domain/entities/user-preferences.js";
import { AccountType, PurchaseCycle, UserRole } from "../../src/domain/enums.js";
import type { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import type { ContractRepositories } from "../contracts/repository-contract.js";
import { RecordingQueue } from "./card-cutoff-support.js";

export const MEXICO = "America/Mexico_City";
export const MAZATLAN = "America/Mazatlan";

// Mediodia del 18 de diciembre de 2026 en Ciudad de Mexico: dia de corte de la tarjeta de estas pruebas.
export const CUTOFF_NOON = "2026-12-18T18:00:00Z";

export function cutoffDayWorld(
    start = CUTOFF_NOON,
    repos: ContractRepositories = createMemoryRepositories({ seedCatalog: false }),
) {
    let current = new Date(start);
    const now = (): Date => current;
    const zones = new PreferencesTimeZoneResolver(repos.userPreferencesRepository);
    const domainEvents = new TransactionalDomainEventRecorder({
        events: repos.eventRepository,
        unitOfWork: repos.unitOfWork,
        bus: new DomainEventBus(),
    });
    const realSync = new SyncDebtsForPurchase(repos.personalDebtRepository, domainEvents, now);
    const syncCalls: string[] = [];
    const debtSync = {
        sync: async (purchase: InstallmentPurchase) => {
            syncCalls.push(purchase.id);
            await realSync.sync(purchase);
        },
    };
    const payUseCase = new PayInstallment(
        repos.installmentPurchaseRepository,
        repos.movementRepository,
        repos.accountRepository,
        repos.unitOfWork,
        domainEvents,
        now,
        debtSync,
        zones,
    );
    const chargeUseCase = new ChargeInstallment(
        repos.installmentPurchaseRepository,
        repos.movementRepository,
        repos.accountRepository,
        repos.unitOfWork,
        domainEvents,
        debtSync,
        zones,
    );
    const advanceUseCase = new AdvanceInstallments(
        repos.installmentPurchaseRepository,
        repos.movementRepository,
        repos.accountRepository,
        repos.unitOfWork,
        domainEvents,
        now,
        debtSync,
    );
    const createUseCase = new CreateInstallmentPurchaseForOwner(
        repos.installmentPurchaseRepository,
        repos.accountRepository,
        repos.unitOfWork,
        domainEvents,
        now,
        zones,
    );
    const queue = new RecordingQueue();
    const sweeper = new ScheduleInstallmentCharges(
        repos.installmentPurchaseRepository,
        repos.accountRepository,
        queue,
        { batch: 200, enqueueTimeoutMs: 200 },
        undefined,
        repos.unitOfWork,
        zones,
    );

    const user = async (zone: string | null = null, id: string = randomUUID()): Promise<AuthenticatedContext> => {
        if (zone !== null) {
            await repos.userPreferencesRepository.save(
                UserPreferences.empty(id).apply({ timeZone: zone }, new Date("2026-12-01T00:00:00Z")).preferences,
            );
        }
        return { ownerUserId: id, role: UserRole.MEMBER };
    };

    const card = async (
        owner: AuthenticatedContext,
        props: { cutOffDay?: number; cycle?: PurchaseCycle } = {},
    ): Promise<Account> => {
        const account = Account.create({
            id: randomUUID(),
            userId: owner.ownerUserId,
            name: "Tarjeta",
            type: AccountType.CREDIT,
            creditLimitInCents: 10_000_000,
            cutOffDay: props.cutOffDay ?? 18,
            cutOffDayPurchaseCycle: props.cycle ?? PurchaseCycle.NEXT,
            paymentDueDays: 20,
        });
        await repos.accountRepository.save(account);
        return account;
    };

    const buy = (
        owner: AuthenticatedContext,
        accountId: string,
        overrides: { totalInstallments?: number; monthlyPaymentInCents?: number } = {},
    ): Promise<InstallmentPurchase> => {
        const totalInstallments = overrides.totalInstallments ?? 6;
        const monthlyPaymentInCents = overrides.monthlyPaymentInCents ?? 1_000;
        return createUseCase.execute({
            context: owner,
            accountId,
            description: "Laptop",
            totalAmountInCents: totalInstallments * monthlyPaymentInCents,
            totalInstallments,
            monthlyPaymentInCents,
        });
    };

    const events = async () =>
        (await repos.eventRepository.search({ page: 1, limit: 200, order: "asc", visibility: { kind: "all" } })).items;

    const state = async (accountId: string, purchaseId: string) => {
        const account = await repos.accountRepository.findById(accountId);
        const purchase = await repos.installmentPurchaseRepository.findById(purchaseId);
        return {
            balance: account?.currentBalance.amountInCents,
            reserved: account?.installmentReserved.amountInCents,
            movements: (await repos.movementRepository.findByAccount(accountId)).length,
            events: (await events()).length,
            syncCalls: syncCalls.length,
            paid: purchase?.paidInstallments,
            advanced: purchase?.advancedInstallments,
            remaining: purchase?.remainingInstallments,
            next: purchase?.nextChargeDate,
        };
    };

    const charges = async (accountId: string) =>
        (await repos.movementRepository.findByAccount(accountId)).filter(
            (movement) => movement.installmentNumber !== null,
        );

    return {
        repos,
        zones,
        queue,
        sweeper,
        syncCalls,
        user,
        card,
        buy,
        events,
        state,
        charges,
        at: (iso: string): void => {
            current = new Date(iso);
        },
        pay: (owner: AuthenticatedContext, purchaseId: string) => payUseCase.execute({ purchaseId, context: owner }),
        charge: (purchaseId: string, installmentNumber: number, iso: string) =>
            chargeUseCase.execute({ purchaseId, installmentNumber, now: new Date(iso) }),
        advance: (owner: AuthenticatedContext, purchaseId: string, count: number) =>
            advanceUseCase.execute({ context: owner, purchaseId, count }),
        sweep: (iso: string) => sweeper.execute({ now: new Date(iso) }),
    };
}

export type CutoffDayWorld = Awaited<ReturnType<typeof cutoffDayWorld>>;
