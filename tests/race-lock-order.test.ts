import { InvitationThrottle } from "../src/application/invitation-throttle.js";
import { generateInvitationCode, hashInvitationCode } from "../src/application/invitation-code.js";
import { HouseholdInvitation } from "../src/domain/entities/household-invitation.js";
import { ChargeNextInstallment } from "./support/charge-next-installment.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { authorizeInGroupLocked } from "../src/application/guards/authorize-in-group.js";
import { lockAccounts } from "../src/application/guards/lock-accounts.js";
import { ChargeInstallment } from "../src/application/use-cases/installment-purchases/charge-installment.js";
import { todayIn } from "../src/application/business-date.js";
import { addDays } from "../src/domain/civil-date.js";
import { AdvanceInstallments } from "../src/application/use-cases/advance-installments.js";
import { CancelInstallmentPurchase } from "../src/application/use-cases/cancel-installment-purchase.js";
import { DeleteAccount } from "../src/application/use-cases/delete-account.js";
import { DeleteMovement } from "../src/application/use-cases/delete-movement.js";
import { DeleteGroup } from "../src/application/use-cases/groups/delete-group.js";
import { UpdateMemberRole } from "../src/application/use-cases/members/update-member-role.js";
import { DeleteExpense } from "../src/application/use-cases/expenses/delete-expense.js";
import { UpdateExpense } from "../src/application/use-cases/expenses/update-expense.js";
import { CreateParticipation } from "../src/application/use-cases/participations/create-participation.js";
import { DeleteParticipation } from "../src/application/use-cases/participations/delete-participation.js";
import { UpdateParticipation } from "../src/application/use-cases/participations/update-participation.js";
import { SettleDebt } from "../src/application/use-cases/settlements/settle-debt.js";
import { CrossBalanceLedger } from "../src/application/cross-balance-ledger.js";
import { Expense } from "../src/domain/entities/expense.js";
import { ExpenseParticipation } from "../src/domain/entities/expense-participation.js";
import { AcceptInvitation } from "../src/application/use-cases/invitations/accept-invitation.js";
import { RegisterCardPayment } from "../src/application/use-cases/register-card-payment.js";
import { RegisterMovement } from "../src/application/use-cases/register-movement.js";
import { UpdateAccount } from "../src/application/use-cases/update-account.js";
import { UpdateMovement } from "../src/application/use-cases/update-movement.js";
import type { AuthenticatedContext } from "../src/application/request-context.js";
import { Account } from "../src/domain/entities/account.js";
import { Group } from "../src/domain/entities/group.js";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { AccountType, GroupRole, MovementType, UserRole } from "../src/domain/enums.js";
import { ForbiddenError, NotFoundError } from "../src/domain/errors.js";
import { Permission } from "../src/domain/permissions.js";
import type { IAccountRepository } from "../src/domain/repositories/account-repository.js";
import { Money } from "../src/domain/value-objects/money.js";
import { createMemoryRepositories } from "./helpers.js";
import { makeUser } from "./support/auth-support.js";
import { createChargeInstallment } from "../src/application/installment-charge-wiring.js";
import { noopDomainEventRecorder } from "../src/application/domain-event-recorder.js";
import { CreatePersonalDebt } from "../src/application/use-cases/personal-debts/create-personal-debt.js";
import type { CreatePersonalDebtSource } from "../src/application/use-cases/personal-debts/create-personal-debt.js";
import { SyncDebtsForPurchase } from "../src/application/use-cases/personal-debts/sync-debts-for-purchase.js";
import { RecordCollectionIncome } from "../src/application/use-cases/personal-debts/record-collection-income.js";
import { RegisterDebtCollection } from "../src/application/use-cases/personal-debts/register-debt-collection.js";
import { PersonalDebt } from "../src/domain/entities/personal-debt.js";
import { PersonalDebtOrigin } from "../src/domain/enums.js";
import { seedWorld as seedDebtWorld } from "./contracts/personal-debt-repository-contract.js";
import { DEMO_USER_ID, seedFixtures } from "./contracts/fixtures.js";

import { testFolio } from "./support/folio.js";
import { DEFAULT_TIME_ZONE } from "../src/domain/time-zone-catalog.js";
import { fixedTimeZoneResolver } from "../src/application/time-zone-resolver.js";
import { categoryResolver } from "./support/category-resolver.js";

type Log = string[];

// Registra cada llamada a los repositorios para fijar el orden en que un caso de uso lee, bloquea y escribe.
function spied<T extends object>(name: string, repository: T, log: Log): T {
    return new Proxy(repository, {
        get(target, property, receiver) {
            const value = Reflect.get(target, property, receiver) as unknown;
            if (typeof value !== "function" || typeof property !== "string") return value;
            return (...args: unknown[]) => {
                log.push(`${name}.${property}`);
                return (value as (...parameters: unknown[]) => unknown).apply(target, args);
            };
        },
    });
}

function world() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const log: Log = [];
    const accounts = spied("accounts", repos.accountRepository, log);
    const movements = spied("movements", repos.movementRepository, log);
    const purchases = spied("purchases", repos.installmentPurchaseRepository, log);
    const groups = spied("groups", repos.groupRepository, log);
    const memberships = spied("memberships", repos.groupMembershipRepository, log);
    return { repos, log, accounts, movements, purchases, groups, memberships };
}

const owner = randomUUID();
const context = { ownerUserId: owner };

async function seedAccount(repos: ReturnType<typeof createMemoryRepositories>, fundsInCents = 0) {
    const account = Account.create({ id: randomUUID(), userId: owner, name: "Cuenta", type: AccountType.DEBIT });
    if (fundsInCents > 0) {
        account.applyMovement(MovementType.INCOME, Money.fromCents(fundsInCents));
    }
    await repos.accountRepository.save(account);
    return account;
}

const firstWrite = (log: Log): number => log.findIndex((entry) => /\.(save|delete)$/.test(entry));

void test("un movimiento bloquea las cuentas antes de escribir y A hacia B y B hacia A piden el mismo orden", async () => {
    const { repos, log, accounts, movements } = world();
    const first = await seedAccount(repos, 100);
    const second = await seedAccount(repos, 100);
    const asked: string[][] = [];
    const recording: IAccountRepository = {
        findById: (id) => accounts.findById(id),
        findByUser: (userId) => accounts.findByUser(userId),
        findForUpdate: (ids) => {
            asked.push([...ids]);
            return accounts.findForUpdate(ids);
        },
        findCreditWithCutOff: (query) => accounts.findCreditWithCutOff(query),
        findOwnerIds: (ids) => accounts.findOwnerIds(ids),
        save: (account) => accounts.save(account),
        delete: (id) => accounts.delete(id),
        deleteByUser: (userId) => accounts.deleteByUser(userId),
    };
    const ordered = new RegisterMovement(movements, recording, repos.unitOfWork);
    for (const [from, to] of [
        [first, second],
        [second, first],
    ]) {
        log.length = 0;
        await ordered.execute({
            accountId: from.id,
            type: MovementType.TRANSFER,
            amountInCents: 10,
            description: "transferencia",
            destinationAccountId: to.id,
            context,
        });
        const lock = log.indexOf("accounts.findForUpdate");
        assert.ok(lock >= 0 && lock < firstWrite(log), "el bloqueo precede a toda escritura");
    }
    const ascending = [first.id, second.id].sort();
    assert.deepEqual(asked, [ascending, ascending]);
});

void test("editar y borrar un movimiento relee el movimiento despues de bloquear las cuentas", async () => {
    const { repos, log, accounts, movements } = world();
    const account = await seedAccount(repos, 100);
    const movement = await new RegisterMovement(
        repos.movementRepository,
        repos.accountRepository,
        repos.unitOfWork,
    ).execute({
        accountId: account.id,
        type: MovementType.INCOME,
        amountInCents: 10,
        description: "ingreso",
        context,
    });
    log.length = 0;
    await new DeleteMovement(
        movements,
        accounts,
        repos.unitOfWork,
        noopDomainEventRecorder,
        repos.personalDebtRepository,
    ).execute({
        accountId: account.id,
        movementId: movement.id,
        context,
    });
    const lock = log.indexOf("accounts.findForUpdate");
    assert.ok(lock >= 0);
    assert.ok(log.slice(lock).includes("movements.findById"), "relectura bajo el bloqueo");
    assert.ok(lock < firstWrite(log));

    const kept = await new RegisterMovement(
        repos.movementRepository,
        repos.accountRepository,
        repos.unitOfWork,
    ).execute({
        accountId: account.id,
        type: MovementType.INCOME,
        amountInCents: 10,
        description: "ingreso",
        context,
    });
    log.length = 0;
    await new UpdateMovement(
        movements,
        accounts,
        repos.unitOfWork,
        noopDomainEventRecorder,
        repos.personalDebtRepository,
    ).execute({
        accountId: account.id,
        movementId: kept.id,
        context,
        edit: {
            amountInCents: 20,
            type: MovementType.INCOME,
            accountId: account.id,
            date: new Date(),
            description: "editado",
        },
    });
    const updateLock = log.indexOf("accounts.findForUpdate");
    assert.ok(updateLock >= 0);
    assert.ok(log.slice(updateLock).includes("movements.findById"));
    assert.ok(updateLock < firstWrite(log));
});

void test("renombrar una cuenta conserva el saldo de la copia bloqueada aunque la lectura previa estuviera obsoleta", async () => {
    const { repos } = world();
    const stale = await seedAccount(repos, 0);
    const fresh = stale.clone();
    fresh.applyMovement(MovementType.INCOME, Money.fromCents(500));
    const saved: Account[] = [];
    const lagging: IAccountRepository = {
        findById: () => Promise.resolve(stale),
        findByUser: (userId) => repos.accountRepository.findByUser(userId),
        findForUpdate: () => Promise.resolve([fresh]),
        findCreditWithCutOff: (query) => repos.accountRepository.findCreditWithCutOff(query),
        findOwnerIds: (ids) => repos.accountRepository.findOwnerIds(ids),
        save: (account) => {
            saved.push(account);
            return Promise.resolve();
        },
        delete: () => Promise.resolve(),
        deleteByUser: () => Promise.resolve(),
    };
    await new UpdateAccount(lagging, repos.unitOfWork).execute({
        accountId: stale.id,
        context,
        changes: { name: "Renombrada" },
    });
    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, "Renombrada");
    assert.equal(saved[0].currentBalance.amountInCents, 500);
});

void test("borrar una cuenta comprueba movimientos y saldo despues de bloquearla", async () => {
    const { repos, log, accounts } = world();
    const account = await seedAccount(repos);
    const movements = spied("movements", repos.movementRepository, log);
    await new DeleteAccount(accounts, movements, repos.installmentPurchaseRepository, repos.unitOfWork).execute({
        accountId: account.id,
        context,
    });
    assert.ok(log.indexOf("accounts.findForUpdate") < log.indexOf("movements.findByAccount"));
});

async function seedPurchase(repos: ReturnType<typeof createMemoryRepositories>, accountId: string) {
    const card = await repos.accountRepository.findById(accountId);
    const today = addDays(todayIn(new Date(), DEFAULT_TIME_ZONE), -1);
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId,
        description: "Televisor",
        totalAmountInCents: 30_000,
        totalInstallments: 3,
        monthlyPaymentInCents: 10_000,
        schedule: { chargeDay: card?.cutOffDay ?? today.day, today, cycle: null },
    });
    if (card?.type === AccountType.CREDIT) {
        card.reserveCredit(purchase.remainingDebt);
        await repos.accountRepository.save(card);
    }
    await repos.installmentPurchaseRepository.save(purchase);
    return purchase;
}

void test("pagar, adelantar y cancelar una compra bloquean primero la compra y despues su cuenta", async () => {
    const { repos, log, accounts, movements, purchases } = world();
    const card = Account.create({
        id: randomUUID(),
        userId: owner,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
    });
    await repos.accountRepository.save(card);
    const purchase = await seedPurchase(repos, card.id);
    const due = await seedPurchase(repos, card.id);
    const operations: [string, () => Promise<unknown>][] = [
        [
            "pagar",
            () =>
                new ChargeNextInstallment(purchases, movements, accounts, repos.unitOfWork).execute({
                    purchaseId: purchase.id,
                }),
        ],
        [
            "cargar",
            () =>
                new ChargeInstallment(purchases, movements, accounts, repos.unitOfWork).execute({
                    purchaseId: due.id,
                    installmentNumber: 1,
                    now: new Date(Date.now() + 40 * 86_400_000),
                }),
        ],
        [
            "adelantar",
            () =>
                new AdvanceInstallments(purchases, movements, accounts, repos.unitOfWork).execute({
                    purchaseId: purchase.id,
                    count: 1,
                }),
        ],
        [
            "cancelar",
            () =>
                new CancelInstallmentPurchase(purchases, movements, accounts, repos.unitOfWork).execute({
                    purchaseId: purchase.id,
                    context,
                }),
        ],
    ];
    for (const [name, run] of operations) {
        log.length = 0;
        await run();
        const purchaseLock = log.indexOf("purchases.findByIdForUpdate");
        const accountLock = log.indexOf("accounts.findForUpdate");
        assert.ok(purchaseLock >= 0 && accountLock > purchaseLock, `${name}: compra antes que cuenta`);
        assert.ok(accountLock < firstWrite(log), `${name}: bloqueos antes de escribir`);
    }
});

function authContext(userId: string, role = UserRole.MEMBER): AuthenticatedContext {
    return { ownerUserId: userId, role };
}

async function seedHome(repos: ReturnType<typeof createMemoryRepositories>) {
    const admin = makeUser();
    const group = Group.create({ id: randomUUID(), name: "Casa", createdBy: admin.id });
    await repos.userRepository.save(admin);
    await repos.groupRepository.save(group);
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: group.id, userId: admin.id, role: GroupRole.GROUP_ADMIN }),
    );
    return { admin, group };
}

void test("quien no pertenece al hogar nunca toma el bloqueo y quien pertenece lo toma entre dos autorizaciones", async () => {
    const { repos, log, groups, memberships } = world();
    const { admin, group } = await seedHome(repos);
    const input = { groupId: group.id, permission: Permission.RESOURCE_MANAGE, groups, memberships };

    log.length = 0;
    await assert.rejects(authorizeInGroupLocked({ ...input, context: authContext(randomUUID()) }), ForbiddenError);
    assert.ok(!log.includes("groups.lockForUpdate"));

    log.length = 0;
    await authorizeInGroupLocked({ ...input, context: authContext(admin.id) });
    const lock = log.indexOf("groups.lockForUpdate");
    assert.ok(lock > log.indexOf("groups.findById"));
    assert.ok(log.slice(lock).includes("groups.findById"), "reautoriza bajo el bloqueo");
});

void test("un hogar borrado o una pertenencia retirada durante la espera deciden al reautorizar", async () => {
    const { repos, groups, memberships } = world();
    const { admin, group } = await seedHome(repos);
    const gone = {
        findById: (id: string) => groups.findById(id),
        lockForUpdate: async (id: string) => {
            await repos.groupRepository.softDelete(id, new Date());
        },
    };
    await assert.rejects(
        authorizeInGroupLocked({
            context: authContext(admin.id),
            groupId: group.id,
            permission: Permission.RESOURCE_MANAGE,
            groups: gone,
            memberships,
        }),
        NotFoundError,
    );

    const other = await seedHome(repos);
    const expelling = {
        findById: (id: string) => groups.findById(id),
        lockForUpdate: async (id: string) => {
            await repos.groupMembershipRepository.remove(id, other.admin.id);
        },
    };
    await assert.rejects(
        authorizeInGroupLocked({
            context: authContext(other.admin.id),
            groupId: other.group.id,
            permission: Permission.RESOURCE_MANAGE,
            groups: expelling,
            memberships,
        }),
        ForbiddenError,
    );
});

void test("N100 R14: aceptar una invitación toma el bloqueo del hogar antes de insertar", async () => {
    const { repos, log, groups, memberships } = world();
    const { admin, group } = await seedHome(repos);
    const guest = makeUser();
    await repos.userRepository.save(guest);
    const code = generateInvitationCode();
    await repos.householdInvitationRepository.insert(
        HouseholdInvitation.issue({
            id: randomUUID(),
            groupId: group.id,
            createdBy: admin.id,
            role: GroupRole.MEMBER,
            codeHash: hashInvitationCode(code),
            now: new Date(),
        }),
    );
    log.length = 0;
    await new AcceptInvitation({
        groups,
        memberships,
        users: repos.userRepository,
        invitations: repos.householdInvitationRepository,
        unitOfWork: repos.unitOfWork,
        throttle: new InvitationThrottle(new MemoryLoginAttemptStore()),
    }).execute({ context: authContext(guest.id), code, ip: "127.0.0.1" });
    const lock = log.indexOf("groups.lockForUpdate");
    assert.ok(lock >= 0 && lock < log.indexOf("memberships.insert"));
});

void test("lockAccounts pide los ids ascendentes sin repetir y un id ausente es 404", async () => {
    const { repos, log, accounts } = world();
    const first = await seedAccount(repos);
    const second = await seedAccount(repos);
    const ascending = [first.id, second.id].sort();
    log.length = 0;
    const locked = await lockAccounts(accounts, [ascending[1], null, ascending[0], ascending[1], undefined]);
    assert.deepEqual([...locked.keys()], ascending);
    assert.deepEqual(log, ["accounts.findForUpdate"]);
    await assert.rejects(lockAccounts(accounts, [first.id, randomUUID()]), NotFoundError);
});

void test("cambiar un rol y borrar el hogar toman el bloqueo antes de decidir sobre administradores o hijos", async () => {
    const { repos, log, groups, memberships } = world();
    const { admin, group } = await seedHome(repos);
    const guest = makeUser();
    await repos.userRepository.save(guest);
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: group.id, userId: guest.id, role: GroupRole.MEMBER }),
    );

    log.length = 0;
    await new UpdateMemberRole(groups, memberships, repos.userRepository, repos.unitOfWork).execute({
        context: authContext(admin.id),
        groupId: group.id,
        userId: guest.id,
        role: GroupRole.READER,
    });
    assert.ok(log.indexOf("groups.lockForUpdate") < log.indexOf("memberships.save"));

    log.length = 0;
    const expenses = spied("expenses", repos.expenseRepository, log);
    await new DeleteGroup(
        groups,
        memberships,
        expenses,
        repos.settlementRepository,
        repos.loanRepository,
        repos.unitOfWork,
    ).execute({
        context: authContext(admin.id),
        groupId: group.id,
    });
    assert.ok(log.indexOf("groups.lockForUpdate") < log.indexOf("expenses.search"));
    assert.ok(log.indexOf("expenses.search") < log.indexOf("groups.softDelete"));
});

void test("saldar y tocar gastos y participaciones: un ajeno recibe 403 sin tomar el bloqueo del hogar y un miembro si", async () => {
    const { repos, log, groups, memberships } = world();
    const { admin, group } = await seedHome(repos);
    const expense = Expense.create({
        id: randomUUID(),
        groupId: group.id,
        folio: testFolio(),
        paidBy: admin.id,
        categoryId: randomUUID(),
        description: "Cena",
        amountInCents: 1000,
    });
    await repos.expenseRepository.save(expense);
    const share = ExpenseParticipation.create({
        id: randomUUID(),
        expenseId: expense.id,
        userId: admin.id,
        amountInCents: 500,
    });
    await repos.expenseParticipationRepository.save(share);

    const ledgerLog: string[] = [];
    const ledger = new CrossBalanceLedger(spied("ledger", repos.crossBalanceRepository, ledgerLog));
    const expenses = spied("expenses", repos.expenseRepository, log);
    const participations = spied("participations", repos.expenseParticipationRepository, log);
    const access = { groups, memberships, expenses };
    const participationAccess = { ...access, participations };
    const uow = repos.unitOfWork;

    const operations: [string, (actor: AuthenticatedContext) => Promise<unknown>][] = [
        [
            "saldar",
            (actor) =>
                new SettleDebt(
                    groups,
                    memberships,
                    repos.settlementRepository,
                    repos.settlementHistoryRepository,
                    ledger,
                    uow,
                ).execute({
                    context: actor,
                    groupId: group.id,
                    fromUserId: actor.ownerUserId,
                    toUserId: admin.id,
                    amountInCents: 100,
                }),
        ],
        [
            "borrar gasto",
            (actor) =>
                new DeleteExpense(access, repos.expenseParticipationRepository, ledger, uow).execute({
                    context: actor,
                    expenseId: expense.id,
                }),
        ],
        [
            "editar gasto",
            (actor) =>
                new UpdateExpense(
                    access,
                    categoryResolver(repos),
                    repos.expenseParticipationRepository,
                    ledger,
                    uow,
                ).execute({ context: actor, expenseId: expense.id, changes: { description: "Otra" } }),
        ],
        [
            "alta de participacion",
            (actor) =>
                new CreateParticipation(participationAccess, ledger, uow).execute({
                    context: actor,
                    expenseId: expense.id,
                    userId: actor.ownerUserId,
                    amountInCents: 100,
                }),
        ],
        [
            "editar participacion",
            (actor) =>
                new UpdateParticipation(participationAccess, ledger, uow).execute({
                    context: actor,
                    participationId: share.id,
                    changes: { amountInCents: 100 },
                } as never),
        ],
        [
            "borrar participacion",
            (actor) =>
                new DeleteParticipation(participationAccess, ledger, uow).execute({
                    context: actor,
                    participationId: share.id,
                }),
        ],
    ];
    for (const [name, run] of operations) {
        log.length = 0;
        ledgerLog.length = 0;
        await assert.rejects(run(authContext(randomUUID())), ForbiddenError, `${name}: ajeno`);
        const taken = [...log, ...ledgerLog].filter((entry) => /lockForUpdate|lockGroup/.test(entry));
        assert.deepEqual(taken, [], `${name}: un ajeno no toma bloqueos`);

        log.length = 0;
        ledgerLog.length = 0;
        await run(authContext(admin.id)).catch(() => undefined);
        const own = [...log, ...ledgerLog].filter((entry) => /lockForUpdate|lockGroup/.test(entry));
        assert.ok(own.length > 0, `${name}: un miembro si bloquea`);
    }
});

void test("un pago a tarjeta pide ambas cuentas en orden ascendente y bloquea antes de escribir", async () => {
    const { repos, log, accounts, movements } = world();
    const source = await seedAccount(repos, 10_000);
    const card = Account.create({
        id: randomUUID(),
        userId: owner,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 100_000,
        cutOffDay: 15,
    });
    card.applyMovement(MovementType.EXPENSE, Money.fromCents(5_000));
    await repos.accountRepository.save(card);
    const asked: string[][] = [];
    const recording: IAccountRepository = {
        findById: (id) => accounts.findById(id),
        findByUser: (userId) => accounts.findByUser(userId),
        findForUpdate: (ids) => {
            asked.push([...ids]);
            return accounts.findForUpdate(ids);
        },
        findCreditWithCutOff: (query) => accounts.findCreditWithCutOff(query),
        findOwnerIds: (ids) => accounts.findOwnerIds(ids),
        save: (account) => accounts.save(account),
        delete: (id) => accounts.delete(id),
        deleteByUser: (userId) => accounts.deleteByUser(userId),
    };
    await new RegisterCardPayment(movements, recording, repos.unitOfWork).execute({
        cardAccountId: card.id,
        sourceAccountId: source.id,
        amountInCents: 1_000,
        context,
    });
    const lock = log.indexOf("accounts.findForUpdate");
    assert.ok(lock >= 0 && lock < firstWrite(log), "el bloqueo precede a toda escritura");
    assert.deepEqual(asked, [[card.id, source.id].sort()]);
});

// Orden global de bloqueo: compra -> cuentas (ids ascendentes) -> acreedor o deuda; ninguna escritura antes de los bloqueos.
async function debtWorld() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    const log: Log = [];
    const spy = {
        accounts: spied("accounts", repos.accountRepository, log),
        movements: spied("movements", repos.movementRepository, log),
        purchases: spied("purchases", repos.installmentPurchaseRepository, log),
        debts: spied("debts", repos.personalDebtRepository, log),
        collections: spied("collections", repos.debtCollectionRepository, log),
    };
    const world = await seedDebtWorld(repos);
    await repos.accountRepository.save(
        (() => {
            const funded = world.account.clone();
            funded.applyMovement(MovementType.INCOME, Money.fromCents(10_000));
            return funded;
        })(),
    );
    const register = new RegisterMovement(spy.movements, spy.accounts, repos.unitOfWork);
    const create = new CreatePersonalDebt(
        spy.debts,
        repos.contactRepository,
        spy.accounts,
        spy.movements,
        spy.purchases,
        register,
        repos.unitOfWork,
        noopDomainEventRecorder,
    );
    const collect = new RegisterDebtCollection(
        spy.debts,
        spy.collections,
        repos.contactRepository,
        spy.accounts,
        spy.movements,
        new RecordCollectionIncome(register),
        repos.unitOfWork,
        noopDomainEventRecorder,
    );
    return { repos, log, spy, world, create, collect };
}

const indexOfLog = (log: Log, entry: string): number => log.indexOf(entry);

void test("crear una deuda bloquea cuentas y luego al acreedor antes de escribir, en las cuatro fuentes; la de compra bloquea la compra primero", async () => {
    const { log, world, create } = await debtWorld();
    const sources: [string, CreatePersonalDebtSource][] = [
        ["MOVEMENT", { type: "MOVEMENT", movementId: (await world.expense(1_000)).id }],
        ["NEW_EXPENSE", { type: "NEW_EXPENSE", accountId: world.account.id, spentInCents: 100, description: "g" }],
        ["CASH_LOAN", { type: "CASH_LOAN", accountId: world.account.id }],
        ["INSTALLMENT_PURCHASE", { type: "INSTALLMENT_PURCHASE", installmentPurchaseId: world.purchase.id }],
    ];
    for (const [label, source] of sources) {
        log.length = 0;
        await create.execute({
            context: { ownerUserId: DEMO_USER_ID },
            contactId: (await world.contactOf(`C ${label}`)).id,
            concept: label,
            amountInCents: 50,
            source,
        });
        const accountsLock = indexOfLog(log, "accounts.findForUpdate");
        const creditorLock = indexOfLog(log, "debts.lockCreditor");
        assert.ok(accountsLock >= 0 && creditorLock > accountsLock, `${label}: cuentas antes que acreedor`);
        const writes = log.filter((entry) => /^(debts|movements|accounts)\.save$/.test(entry));
        assert.ok(writes.length > 0, label);
        assert.ok(
            log.findIndex((entry) => /^(debts|movements)\.save$/.test(entry)) > creditorLock,
            `${label}: ninguna escritura antes de los bloqueos`,
        );
        if (label === "INSTALLMENT_PURCHASE") {
            const purchaseLock = indexOfLog(log, "purchases.findByIdForUpdate");
            assert.ok(purchaseLock >= 0 && purchaseLock < accountsLock, "la compra se bloquea primero");
        }
    }
});

void test("un cobro bloquea la cuenta destino antes que la deuda y ambos antes de escribir cobro, movimiento o deuda", async () => {
    const { repos, log, world, collect } = await debtWorld();
    const debt = world.debtOn((await world.expense(1_000)).id, { amountInCents: 300 });
    await repos.personalDebtRepository.save(debt);
    log.length = 0;
    await collect.execute({
        context: { ownerUserId: DEMO_USER_ID },
        debtId: debt.id,
        amountInCents: 100,
        accountId: world.account.id,
    });
    const accountLock = indexOfLog(log, "accounts.findForUpdate");
    const debtLock = indexOfLog(log, "debts.findByIdForUpdate");
    assert.ok(accountLock >= 0 && debtLock > accountLock);
    assert.ok(log.findIndex((entry) => entry.endsWith(".save")) > debtLock);
});

void test("el cargo y el pago de una compra con deudas bloquean compra, cuenta y luego las deudas antes de sincronizar", async () => {
    const { repos, log, spy, world } = await debtWorld();
    const msi = PersonalDebt.create({
        id: randomUUID(),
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
    await repos.personalDebtRepository.save(msi);
    const reserved = world.card.clone();
    reserved.reserveCredit(world.purchase.remainingDebt);
    await repos.accountRepository.save(reserved);
    const charge = createChargeInstallment({
        zones: fixedTimeZoneResolver(),
        purchases: spy.purchases,
        movements: spy.movements,
        accounts: spy.accounts,
        events: repos.eventRepository,
        auditLogs: repos.auditLogRepository,
        unitOfWork: repos.unitOfWork,
        debts: spy.debts,
    });
    const purchase = await repos.installmentPurchaseRepository.findById(world.purchase.id);
    assert.ok(purchase?.nextChargeDate);
    log.length = 0;
    await charge.execute({
        purchaseId: world.purchase.id,
        installmentNumber: 1,
        now: new Date(
            Date.UTC(purchase.nextChargeDate.year, purchase.nextChargeDate.month - 1, purchase.nextChargeDate.day, 12),
        ),
    });
    const order = ["purchases.findByIdForUpdate", "accounts.findForUpdate", "debts.findByPurchaseForUpdate"].map(
        (entry) => indexOfLog(log, entry),
    );
    assert.ok(order[0] >= 0 && order[1] > order[0] && order[2] > order[1], JSON.stringify(log));

    const second = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: world.card.id,
        description: "Otra",
        totalAmountInCents: 3_000,
        totalInstallments: 10,
        monthlyPaymentInCents: 300,
        schedule: {
            chargeDay: 10,
            today: addDays(todayIn(new Date(), DEFAULT_TIME_ZONE), -1),
            cycle: null,
        },
    });
    await repos.installmentPurchaseRepository.save(second);
    const again = (await repos.accountRepository.findById(world.card.id))?.clone();
    assert.ok(again);
    again.reserveCredit(second.remainingDebt);
    await repos.accountRepository.save(again);
    await repos.personalDebtRepository.save(
        PersonalDebt.create({
            id: randomUUID(),
            creditorUserId: DEMO_USER_ID,
            contactId: world.contact.id,
            concept: "Otra",
            amountInCents: 500,
            origin: PersonalDebtOrigin.INSTALLMENT_PURCHASE,
            purchaseId: second.id,
            creditorAccountId: world.card.id,
            date: new Date(),
            installmentCount: 10,
        }),
    );
    log.length = 0;
    await new ChargeNextInstallment(
        spy.purchases,
        spy.movements,
        spy.accounts,
        repos.unitOfWork,
        noopDomainEventRecorder,
        () => new Date(),
        new SyncDebtsForPurchase(spy.debts),
    ).execute({ purchaseId: second.id });
    const pay = ["purchases.findByIdForUpdate", "accounts.findForUpdate", "debts.findByPurchaseForUpdate"].map(
        (entry) => indexOfLog(log, entry),
    );
    assert.ok(pay[0] >= 0 && pay[1] > pay[0] && pay[2] > pay[1], JSON.stringify(log));
});
