import { randomUUID } from "node:crypto";
import { CrossBalanceLedger } from "../../src/application/cross-balance-ledger.js";
import { DomainEventBus } from "../../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import type { AuthenticatedContext } from "../../src/application/request-context.js";
import { GetLoan } from "../../src/application/use-cases/loans/get-loan.js";
import { LiquidateLoanForGroup } from "../../src/application/use-cases/loans/liquidate-loan-for-group.js";
import { ListLoanPayments } from "../../src/application/use-cases/loans/list-loan-payments.js";
import { ListLoans } from "../../src/application/use-cases/loans/list-loans.js";
import { RegisterLoanForGroup } from "../../src/application/use-cases/loans/register-loan-for-group.js";
import { RegisterLoanPaymentForGroup } from "../../src/application/use-cases/loans/register-loan-payment-for-group.js";
import { DeleteGroup } from "../../src/application/use-cases/groups/delete-group.js";
import { RemoveMember } from "../../src/application/use-cases/members/remove-member.js";
import { RegisterLoan } from "../../src/application/use-cases/register-loan.js";
import { User } from "../../src/domain/entities/user.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import type { Loan } from "../../src/domain/entities/loan.js";
import { GroupRole, UserRole } from "../../src/domain/enums.js";
import type { ICrossBalanceRepository } from "../../src/domain/repositories/cross-balance-repository.js";
import type { IEventRepository } from "../../src/domain/repositories/event-repository.js";
import type { ILoanPaymentRepository } from "../../src/domain/repositories/loan-payment-repository.js";
import type { ILoanRepository } from "../../src/domain/repositories/loan-repository.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import type { ContractRepositories } from "../contracts/repository-contract.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "../contracts/fixtures.js";

export const BORROWER_ID = "33333333-3333-4333-8333-333333333333";
export const READER_ID = "44444444-4444-4444-8444-444444444444";
export const OUTSIDER_ID = "55555555-5555-4555-8555-555555555555";
export const ADMIN_ID = DEMO_USER_ID;
export const LENDER_ID = OTHER_USER_ID;
export const GROUP_ID = DEMO_GROUP_ID;

export const ctx = (ownerUserId: string, role: UserRole = UserRole.MEMBER): AuthenticatedContext => ({
    ownerUserId,
    role,
});

export interface LoanWorldWraps {
    loans?: (inner: ILoanRepository) => ILoanRepository;
    payments?: (inner: ILoanPaymentRepository) => ILoanPaymentRepository;
    balances?: (inner: ICrossBalanceRepository) => ICrossBalanceRepository;
    events?: (inner: IEventRepository) => IEventRepository;
}

// Sustituye solo los métodos indicados; el resto delega con `this` correcto en el objeto original.
export function around<T extends object>(
    target: T,
    overrides: { [K in keyof T]?: T[K] extends (...args: infer A) => infer R ? (inner: T, ...args: A) => R : never },
): T {
    return new Proxy(target, {
        get(inner, property) {
            const replacement = (overrides as Record<PropertyKey, unknown>)[property];
            if (typeof replacement === "function") {
                return (...args: unknown[]) => (replacement as (...a: unknown[]) => unknown)(inner, ...args);
            }
            const value: unknown = Reflect.get(inner, property, inner);
            return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(inner) : value;
        },
    });
}

// Hogar de pruebas: ADMIN (administrador del hogar), LENDER y BORROWER (miembros), READER (lector). OUTSIDER no pertenece.
export async function loanWorld(wraps: LoanWorldWraps = {}) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return loanWorldOn(repos, wraps);
}

// Sobre cualquier respaldo que ya tenga los datos base (memoria o PostgreSQL con `seedFixtures`).
export async function loanWorldOn(repos: ContractRepositories, wraps: LoanWorldWraps = {}) {
    for (const [index, id] of [BORROWER_ID, READER_ID, OUTSIDER_ID].entries()) {
        await repos.userRepository.save(
            User.create({ id, email: `loan${String(index)}@example.test`, passwordHash: "opaque-hash", name: "Loan" }),
        );
    }
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: GROUP_ID, userId: BORROWER_ID, role: GroupRole.MEMBER }),
    );
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: GROUP_ID, userId: READER_ID, role: GroupRole.READER }),
    );

    const loans = wraps.loans ? wraps.loans(repos.loanRepository) : repos.loanRepository;
    const payments = wraps.payments ? wraps.payments(repos.loanPaymentRepository) : repos.loanPaymentRepository;
    const balances = wraps.balances ? wraps.balances(repos.crossBalanceRepository) : repos.crossBalanceRepository;
    const eventRepository = wraps.events ? wraps.events(repos.eventRepository) : repos.eventRepository;
    const ledger = new CrossBalanceLedger(balances);
    const domainEvents = new TransactionalDomainEventRecorder({
        events: eventRepository,
        unitOfWork: repos.unitOfWork,
        bus: new DomainEventBus(),
    });
    const access = { groups: repos.groupRepository, memberships: repos.groupMembershipRepository, loans };

    const register = new RegisterLoanForGroup(
        repos.groupRepository,
        repos.groupMembershipRepository,
        new RegisterLoan(loans),
        ledger,
        repos.unitOfWork,
        domainEvents,
    );
    const pay = new RegisterLoanPaymentForGroup(access, payments, ledger, repos.unitOfWork, domainEvents);
    const liquidate = new LiquidateLoanForGroup(access, payments, ledger, repos.unitOfWork, domainEvents);
    const get = new GetLoan(access);
    const list = new ListLoans(repos.groupRepository, repos.groupMembershipRepository, loans);
    const listPayments = new ListLoanPayments(access, payments);

    const removeMember = new RemoveMember(
        repos.groupRepository,
        repos.groupMembershipRepository,
        repos.userRepository,
        {
            expenses: repos.expenseRepository,
            participations: repos.expenseParticipationRepository,
            settlements: repos.settlementRepository,
            loans,
        },
        repos.unitOfWork,
    );
    const deleteGroup = new DeleteGroup(
        repos.groupRepository,
        repos.groupMembershipRepository,
        repos.expenseRepository,
        repos.settlementRepository,
        loans,
        repos.unitOfWork,
    );

    const create = (
        context: AuthenticatedContext,
        overrides: Partial<Parameters<RegisterLoanForGroup["execute"]>[0]> = {},
    ): Promise<Loan> =>
        register.execute({
            context,
            groupId: GROUP_ID,
            lenderId: LENDER_ID,
            borrowerId: BORROWER_ID,
            amountInCents: 10000,
            description: "renta",
            ...overrides,
        });

    // Filas firmadas: un monto positivo significa que A debe a B. `net` devuelve lo que el grupo le debe a quien consulta.
    const rows = async (): Promise<[string, string, number][]> =>
        (await repos.crossBalanceRepository.findByGroup(GROUP_ID)).map((row) => [
            row.userAId,
            row.userBId,
            row.amount.amountInCents,
        ]);
    const net = async (userId: string): Promise<number> => {
        let total = 0;
        for (const [a, b, amount] of await rows()) {
            if (a === userId) total -= amount;
            if (b === userId) total += amount;
        }
        return total;
    };
    const events = async () =>
        (await repos.eventRepository.search({ page: 1, limit: 100, order: "asc", visibility: { kind: "all" } })).items;

    return {
        repos,
        ledger,
        register,
        pay,
        liquidate,
        get,
        list,
        listPayments,
        removeMember,
        deleteGroup,
        create,
        rows,
        net,
        events,
        newId: randomUUID,
    };
}
