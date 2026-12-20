import { ListAllMovements } from "../../src/application/use-cases/list-all-movements.js";
import { ListCardCutoffs } from "../../src/application/use-cases/list-card-cutoffs.js";
import { GetDashboardSummary } from "../../src/application/use-cases/dashboard/get-dashboard-summary.js";
import { GetDebtSummary } from "../../src/application/use-cases/personal-debts/queries.js";
import { ListRecurringPaymentOccurrences } from "../../src/application/use-cases/recurring-payments/list-recurring-payment-occurrences.js";
import type { AuthenticatedContext } from "../../src/application/request-context.js";
import { UserRole } from "../../src/domain/enums.js";
import type { MemoryRepositories } from "../helpers.js";
import { counting } from "./counting-repositories.js";

export type Calls = Record<string, Record<string, number>>;

const WIRED = [
    "accountRepository",
    "installmentPurchaseRepository",
    "userRepository",
    "groupRepository",
    "groupMembershipRepository",
    "crossBalanceRepository",
    "expenseRepository",
    "expenseParticipationRepository",
    "loanRepository",
    "loanPaymentRepository",
    "householdDebtRepository",
    "householdDebtCollectionRepository",
    "settlementRepository",
    "shoppingListRepository",
    "personalDebtRepository",
    "contactRepository",
    "movementRepository",
    "recurringPaymentRepository",
] as const;

type Wired = (typeof WIRED)[number];

// Los mismos repositorios de la app, cada uno detras de un contador; `override` sustituye uno para provocar casos.
export function dashboardUseCase(
    repos: MemoryRepositories,
    now: Date,
    override: Partial<{ [K in Wired]: MemoryRepositories[K] }> = {},
    maxStatementMovements?: number,
): { useCase: GetDashboardSummary; calls: Calls } {
    const calls: Calls = {};
    const wrapped = {} as { [K in Wired]: MemoryRepositories[K] };
    for (const name of WIRED) {
        const counted = counting((override[name] ?? repos[name]) as object);
        calls[name] = counted.calls;
        (wrapped as Record<string, unknown>)[name] = counted.repo;
    }
    const quiet = { warn: () => undefined };
    const useCase = new GetDashboardSummary(
        {
            accounts: wrapped.accountRepository,
            installments: wrapped.installmentPurchaseRepository,
            debts: wrapped.personalDebtRepository,
            users: wrapped.userRepository,
            myShare: {
                groups: wrapped.groupRepository,
                memberships: wrapped.groupMembershipRepository,
                crossBalances: wrapped.crossBalanceRepository,
                expenses: wrapped.expenseRepository,
                participations: wrapped.expenseParticipationRepository,
                loans: wrapped.loanRepository,
                loanPayments: wrapped.loanPaymentRepository,
                debts: wrapped.householdDebtRepository,
                collections: wrapped.householdDebtCollectionRepository,
                settlements: wrapped.settlementRepository,
                shoppingLists: wrapped.shoppingListRepository,
                logger: quiet,
            },
            cardCutoffs: new ListCardCutoffs(
                wrapped.accountRepository,
                wrapped.installmentPurchaseRepository,
                wrapped.movementRepository,
                () => now,
                undefined,
                maxStatementMovements,
            ),
            debtSummary: new GetDebtSummary(
                wrapped.personalDebtRepository,
                wrapped.contactRepository,
                wrapped.accountRepository,
            ),
            allMovements: new ListAllMovements(wrapped.movementRepository, wrapped.accountRepository),
            occurrences: new ListRecurringPaymentOccurrences(
                wrapped.recurringPaymentRepository,
                wrapped.accountRepository,
                () => now,
            ),
        },
        () => now,
    );
    return { useCase, calls };
}

export const contextOf = (userId: string, role: UserRole = UserRole.MEMBER): AuthenticatedContext => ({
    ownerUserId: userId,
    role,
});

export function totalCalls(calls: Calls): number {
    return Object.values(calls).reduce(
        (sum, perMethod) => sum + Object.values(perMethod).reduce((inner, count) => inner + count, 0),
        0,
    );
}
