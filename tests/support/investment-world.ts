import { randomUUID } from "node:crypto";
import { DomainEventBus } from "../../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import type { AuthenticatedContext } from "../../src/application/request-context.js";
import { CreateInvestmentForGroup } from "../../src/application/use-cases/investments/create-investment-for-group.js";
import { GetInvestment } from "../../src/application/use-cases/investments/get-investment.js";
import { ListInvestmentContributions } from "../../src/application/use-cases/investments/list-investment-contributions.js";
import { ListInvestmentReturns } from "../../src/application/use-cases/investments/list-investment-returns.js";
import { ListInvestments } from "../../src/application/use-cases/investments/list-investments.js";
import { RegisterContributionForGroup } from "../../src/application/use-cases/investments/register-contribution-for-group.js";
import { RegisterInvestmentReturn } from "../../src/application/use-cases/investments/register-investment-return.js";
import { Account } from "../../src/domain/entities/account.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import type { Investment } from "../../src/domain/entities/investment.js";
import { User } from "../../src/domain/entities/user.js";
import { AccountType, GroupRole, MovementType, UserRole } from "../../src/domain/enums.js";
import type { IAccountRepository } from "../../src/domain/repositories/account-repository.js";
import type { IEventRepository } from "../../src/domain/repositories/event-repository.js";
import type { IInvestmentContributionRepository } from "../../src/domain/repositories/investment-contribution-repository.js";
import type { IInvestmentRepository } from "../../src/domain/repositories/investment-repository.js";
import type { IInvestmentReturnRepository } from "../../src/domain/repositories/investment-return-repository.js";
import type { IMovementRepository } from "../../src/domain/repositories/movement-repository.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import type { ContractRepositories } from "../contracts/repository-contract.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import { around } from "./loan-world.js";

export { around };

export const ADMIN_ID = DEMO_USER_ID;
export const MEMBER_ID = OTHER_USER_ID;
export const MEMBER2_ID = "33333333-3333-4333-8333-333333333333";
export const READER_ID = "44444444-4444-4444-8444-444444444444";
export const OUTSIDER_ID = "55555555-5555-4555-8555-555555555555";
export const GROUP_ID = DEMO_GROUP_ID;

export const ctx = (ownerUserId: string, role: UserRole = UserRole.MEMBER): AuthenticatedContext => ({
    ownerUserId,
    role,
});

export interface InvestmentWorldWraps {
    investments?: (inner: IInvestmentRepository) => IInvestmentRepository;
    contributions?: (inner: IInvestmentContributionRepository) => IInvestmentContributionRepository;
    returns?: (inner: IInvestmentReturnRepository) => IInvestmentReturnRepository;
    accounts?: (inner: IAccountRepository) => IAccountRepository;
    movements?: (inner: IMovementRepository) => IMovementRepository;
    events?: (inner: IEventRepository) => IEventRepository;
}

// Hogar de pruebas: ADMIN (administrador del hogar), MEMBER y MEMBER2 (miembros), READER (lector). OUTSIDER no pertenece.
export async function investmentWorld(wraps: InvestmentWorldWraps = {}) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return investmentWorldOn(repos, wraps);
}

// Sobre cualquier respaldo que ya tenga los datos base (memoria o PostgreSQL con `seedFixtures`).
export async function investmentWorldOn(repos: ContractRepositories, wraps: InvestmentWorldWraps = {}) {
    for (const [index, id] of [MEMBER2_ID, READER_ID, OUTSIDER_ID].entries()) {
        await repos.userRepository.save(
            User.create({ id, email: `inv${String(index)}@example.test`, passwordHash: "opaque-hash", name: "Inv" }),
        );
    }
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: GROUP_ID, userId: MEMBER2_ID, role: GroupRole.MEMBER }),
    );
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: GROUP_ID, userId: READER_ID, role: GroupRole.READER }),
    );

    const investments = wraps.investments ? wraps.investments(repos.investmentRepository) : repos.investmentRepository;
    const contributions = wraps.contributions
        ? wraps.contributions(repos.investmentContributionRepository)
        : repos.investmentContributionRepository;
    const returns = wraps.returns ? wraps.returns(repos.investmentReturnRepository) : repos.investmentReturnRepository;
    const accounts = wraps.accounts ? wraps.accounts(repos.accountRepository) : repos.accountRepository;
    const movements = wraps.movements ? wraps.movements(repos.movementRepository) : repos.movementRepository;
    const eventRepository = wraps.events ? wraps.events(repos.eventRepository) : repos.eventRepository;
    const domainEvents = new TransactionalDomainEventRecorder({
        events: eventRepository,
        unitOfWork: repos.unitOfWork,
        bus: new DomainEventBus(),
    });
    const access = { groups: repos.groupRepository, memberships: repos.groupMembershipRepository, investments };

    const createUseCase = new CreateInvestmentForGroup(
        repos.groupRepository,
        repos.groupMembershipRepository,
        investments,
        repos.unitOfWork,
        domainEvents,
    );
    const contribute = new RegisterContributionForGroup(
        access,
        contributions,
        movements,
        accounts,
        repos.unitOfWork,
        domainEvents,
    );
    const registerReturn = new RegisterInvestmentReturn(access, returns, repos.unitOfWork, domainEvents);
    const get = new GetInvestment(access);
    const list = new ListInvestments(repos.groupRepository, repos.groupMembershipRepository, investments);
    const listContributions = new ListInvestmentContributions(access, contributions);
    const listReturns = new ListInvestmentReturns(access, returns);

    const create = (
        context: AuthenticatedContext,
        overrides: Partial<Parameters<CreateInvestmentForGroup["execute"]>[0]> = {},
    ): Promise<Investment> => createUseCase.execute({ context, groupId: GROUP_ID, name: "Fondo", ...overrides });

    // Cuenta personal con saldo inicial (ingreso directo sobre la entidad).
    const accountFor = async (userId: string, balanceInCents: number): Promise<Account> => {
        const account = Account.create({ id: randomUUID(), userId, name: "Cuenta", type: AccountType.DEBIT });
        if (balanceInCents > 0) account.applyMovement(MovementType.INCOME, Money.fromCents(balanceInCents));
        await repos.accountRepository.save(account);
        return account;
    };
    const balanceOf = async (account: Account): Promise<number> =>
        (await repos.accountRepository.findById(account.id))?.currentBalance.amountInCents ?? Number.NaN;
    const events = async () =>
        (await repos.eventRepository.search({ page: 1, limit: 100, order: "asc", visibility: { kind: "all" } })).items;

    return {
        repos,
        create,
        contribute,
        registerReturn,
        get,
        list,
        listContributions,
        listReturns,
        accountFor,
        balanceOf,
        events,
        newId: randomUUID,
    };
}

export type InvestmentWorld = Awaited<ReturnType<typeof investmentWorld>>;
