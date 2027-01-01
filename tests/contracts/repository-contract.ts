import { randomUUID } from "node:crypto";
import { chargeNextOn } from "../support/charge-next-installment.js";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { UnitOfWork } from "../../src/application/unit-of-work.js";
import { Account } from "../../src/domain/entities/account.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { User } from "../../src/domain/entities/user.js";
import { AccountType, GroupRole, MovementCategory, MovementType, UserRole } from "../../src/domain/enums.js";
import { UniqueConstraintViolationError } from "../../src/domain/errors.js";
import type { ISecurityAuditRepository } from "../../src/domain/repositories/security-audit-repository.js";
import type { IAuditLogRepository } from "../../src/domain/repositories/audit-log-repository.js";
import type { IContactRepository } from "../../src/domain/repositories/contact-repository.js";
import type { IUserPreferencesRepository } from "../../src/domain/repositories/user-preferences-repository.js";
import type { IRefreshSessionRepository } from "../../src/domain/repositories/refresh-session-repository.js";
import type { IRecurringPaymentRepository } from "../../src/domain/repositories/recurring-payment-repository.js";
import type { IDebtCollectionRepository } from "../../src/domain/repositories/debt-collection-repository.js";
import type { IHouseholdDebtCollectionRepository } from "../../src/domain/repositories/household-debt-collection-repository.js";
import type { IHouseholdDebtRepository } from "../../src/domain/repositories/household-debt-repository.js";
import type { IPersonalDebtRepository } from "../../src/domain/repositories/personal-debt-repository.js";
import type { IBudgetRepository } from "../../src/domain/repositories/budget-repository.js";
import type { ICrossBalanceRepository } from "../../src/domain/repositories/cross-balance-repository.js";
import type { IEventRepository } from "../../src/domain/repositories/event-repository.js";
import type { IExpenseCategoryRepository } from "../../src/domain/repositories/expense-category-repository.js";
import type { IOwnCategoryRepository } from "../../src/domain/repositories/own-category-repository.js";
import type { IExpenseParticipationRepository } from "../../src/domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../../src/domain/repositories/expense-repository.js";
import type { IReleaseNoteRepository } from "../../src/domain/repositories/release-note-repository.js";
import type { IFeedbackRepository } from "../../src/domain/repositories/feedback-repository.js";
import type { IExpenseRequestRepository } from "../../src/domain/repositories/expense-request-repository.js";
import type { IHouseholdProjectionRepository } from "../../src/domain/repositories/household-projection-repository.js";
import type { IGroupMembershipRepository } from "../../src/domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../src/domain/repositories/group-repository.js";
import type { IInvestmentContributionRepository } from "../../src/domain/repositories/investment-contribution-repository.js";
import type { IInvestmentRepository } from "../../src/domain/repositories/investment-repository.js";
import type { IInvestmentReturnRepository } from "../../src/domain/repositories/investment-return-repository.js";
import type { IShoppingListRepository } from "../../src/domain/repositories/shopping-list-repository.js";
import type { ILoanPaymentRepository } from "../../src/domain/repositories/loan-payment-repository.js";
import type { ILoanRepository } from "../../src/domain/repositories/loan-repository.js";
import type { INotificationRepository } from "../../src/domain/repositories/notification-repository.js";
import type { ISettlementHistoryRepository } from "../../src/domain/repositories/settlement-history-repository.js";
import type { ISettlementRepository } from "../../src/domain/repositories/settlement-repository.js";
import type { IAccountTokenRepository } from "../../src/domain/repositories/account-token-repository.js";
import type { ISupportRequestRepository } from "../../src/domain/repositories/support-request-repository.js";
import type { IAccountRepository } from "../../src/domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../src/domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../../src/domain/repositories/movement-repository.js";
import type { IReportDataRepository } from "../../src/domain/repositories/report-data-repository.js";
import type { IUserRepository } from "../../src/domain/repositories/user-repository.js";
import { Email } from "../../src/domain/value-objects/email.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { defineEntityContract } from "./entity-contract.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";

import { HouseholdInvitation } from "../../src/domain/entities/household-invitation.js";
import type { IHouseholdInvitationRepository } from "../../src/domain/repositories/household-invitation-repository.js";

export interface ContractRepositories {
    feedbackRepository: IFeedbackRepository;
    releaseNoteRepository: IReleaseNoteRepository;
    supportRequestRepository: ISupportRequestRepository;
    accountRepository: IAccountRepository;
    movementRepository: IMovementRepository;
    installmentPurchaseRepository: IInstallmentPurchaseRepository;
    userRepository: IUserRepository;
    groupRepository: IGroupRepository;
    groupMembershipRepository: IGroupMembershipRepository;
    householdInvitationRepository: IHouseholdInvitationRepository;
    expenseCategoryRepository: IExpenseCategoryRepository;
    ownCategoryRepository: IOwnCategoryRepository;
    expenseRepository: IExpenseRepository;
    expenseParticipationRepository: IExpenseParticipationRepository;
    expenseRequestRepository: IExpenseRequestRepository;
    settlementRepository: ISettlementRepository;
    settlementHistoryRepository: ISettlementHistoryRepository;
    notificationRepository: INotificationRepository;
    budgetRepository: IBudgetRepository;
    crossBalanceRepository: ICrossBalanceRepository;
    loanRepository: ILoanRepository;
    loanPaymentRepository: ILoanPaymentRepository;
    investmentRepository: IInvestmentRepository;
    investmentContributionRepository: IInvestmentContributionRepository;
    investmentReturnRepository: IInvestmentReturnRepository;
    shoppingListRepository: IShoppingListRepository;
    contactRepository: IContactRepository;
    recurringPaymentRepository: IRecurringPaymentRepository;
    refreshSessionRepository: IRefreshSessionRepository;
    accountTokenRepository: IAccountTokenRepository;
    userPreferencesRepository: IUserPreferencesRepository;
    personalDebtRepository: IPersonalDebtRepository;
    debtCollectionRepository: IDebtCollectionRepository;
    householdDebtRepository: IHouseholdDebtRepository;
    householdDebtCollectionRepository: IHouseholdDebtCollectionRepository;
    eventRepository: IEventRepository;
    auditLogRepository: IAuditLogRepository;
    securityAuditRepository: ISecurityAuditRepository;
    householdProjectionRepository: IHouseholdProjectionRepository;
    reportDataRepository: IReportDataRepository;
    unitOfWork: UnitOfWork;
}

export interface ContractBackend {
    repos: ContractRepositories;
    dispose(): Promise<void>;
}

const NOT_A_UUID = "not-a-uuid";
const HOSTILE_TEXT = `O'Brien "quoted" ñ 日本 😀 \\ % _ '); DROP TABLE accounts;--`;

async function saveUsers(userRepository: IUserRepository, count: number): Promise<void> {
    for (let index = 0; index < count; index += 1) {
        await userRepository.save(
            User.create({
                id: randomUUID(),
                email: `user${String(index)}@example.test`,
                passwordHash: "x",
                name: `usera${String(index)}`,
            }),
        );
    }
}

function newAccount(
    overrides: Partial<{
        userId: string;
        name: string;
        type: AccountType;
        cutOffDay: number;
        paymentDueDays: number;
    }> = {},
): Account {
    const type = overrides.type ?? AccountType.DEBIT;
    return Account.create({
        id: randomUUID(),
        userId: overrides.userId ?? DEMO_USER_ID,
        name: overrides.name ?? "Cuenta",
        type,
        creditLimitInCents: type === AccountType.CREDIT ? 100_000 : undefined,
        cutOffDay: overrides.cutOffDay ?? (type === AccountType.CREDIT ? 15 : undefined),
        paymentDueDays: overrides.paymentDueDays,
    });
}

function newMovement(accountId: string, overrides: Partial<{ destinationAccountId: string; type: MovementType }> = {}) {
    const type = overrides.type ?? MovementType.EXPENSE;
    return Movement.create({
        id: randomUUID(),
        accountId,
        destinationAccountId: overrides.destinationAccountId,
        type,
        amountInCents: 1_234,
        category: type === MovementType.TRANSFER ? null : MovementCategory.GROCERIES,
        description: HOSTILE_TEXT,
        date: new Date("2026-05-06T07:08:09.123Z"),
        createdAt: new Date("2026-05-06T07:08:09.456Z"),
    });
}

function newPurchase(accountId: string): InstallmentPurchase {
    return InstallmentPurchase.create({
        id: randomUUID(),
        accountId,
        description: HOSTILE_TEXT,
        totalAmountInCents: 120_000,
        totalInstallments: 12,
        monthlyPaymentInCents: 10_000,
    });
}

export function defineRepositoryContract(label: string, createBackend: () => Promise<ContractBackend>): void {
    void describe(`repository contract: ${label}`, () => {
        async function withBackend(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        defineEntityContract(withBackend);

        void describe("household invitations", () => {
            const now = new Date("2026-12-01T12:00:00.000Z");
            const invitation = (minutes: number, codeHash: string = randomUUID().replaceAll("-", "").repeat(2)) =>
                HouseholdInvitation.issue({
                    id: randomUUID(),
                    groupId: DEMO_GROUP_ID,
                    createdBy: DEMO_USER_ID,
                    role: GroupRole.READER,
                    codeHash,
                    now: new Date(now.getTime() + minutes * 60_000),
                });

            void test("N100 R23: guarda todos los campos y busca por el hash del código", () =>
                withBackend(async ({ householdInvitationRepository: invitations }) => {
                    const created = invitation(0);
                    await invitations.insert(created);
                    assert.deepEqual(await invitations.findByCodeHash(created.codeHash), created);
                    const used = created.use(OTHER_USER_ID, now);
                    await invitations.save(used);
                    assert.deepEqual(await invitations.findById(created.id), used);
                    const revoked = used.revoke(now);
                    await invitations.save(revoked);
                    assert.deepEqual(await invitations.findById(created.id), revoked);
                    assert.equal(await invitations.findByCodeHash("0".repeat(64)), null);
                    assert.equal(await invitations.findById("no-es-uuid"), null);
                    await assert.rejects(
                        invitations.insert(invitation(1, created.codeHash)),
                        UniqueConstraintViolationError,
                    );
                }));

            void test("N100 R5, R23: las vigentes salen de la más nueva a la más antigua", () =>
                withBackend(async ({ householdInvitationRepository: invitations }) => {
                    const [older, newer, used, revoked] = [0, 1, 2, 3].map((minutes) => invitation(minutes));
                    for (const row of [older, newer, used, revoked]) await invitations.insert(row);
                    await invitations.save(used.use(OTHER_USER_ID, now));
                    await invitations.save(revoked.revoke(now));
                    const pending = await invitations.findPendingByGroup(DEMO_GROUP_ID, now);
                    assert.deepEqual(
                        pending.map((row) => row.id),
                        [newer.id, older.id],
                    );
                    const later = new Date(older.expiresAt.getTime());
                    assert.deepEqual(
                        (await invitations.findPendingByGroup(DEMO_GROUP_ID, later)).map((row) => row.id),
                        [newer.id],
                    );
                    assert.deepEqual(await invitations.findPendingByGroup(randomUUID(), now), []);
                }));
        });

        void describe("users", () => {
            void test("guarda y recupera todos los campos con el correo normalizado", () =>
                withBackend(async ({ userRepository }) => {
                    const user = User.create({
                        id: randomUUID(),
                        email: "  Mixed.Case@Example.TEST ",
                        passwordHash: HOSTILE_TEXT,
                        name: HOSTILE_TEXT,
                    });
                    await userRepository.save(user);
                    const found = await userRepository.findById(user.id);
                    assert.ok(found);
                    assert.equal(found.id, user.id);
                    assert.equal(found.email.toString(), "mixed.case@example.test");
                    assert.equal(found.passwordHash, HOSTILE_TEXT);
                    assert.equal(found.name, HOSTILE_TEXT.trim());
                    assert.equal(found.createdAt.getTime(), user.createdAt.getTime());
                }));

            void test("findById desconocido o con id no UUID devuelve null", () =>
                withBackend(async ({ userRepository }) => {
                    assert.equal(await userRepository.findById(randomUUID()), null);
                    assert.equal(await userRepository.findById(NOT_A_UUID), null);
                }));

            void test("findByEmail ignora mayúsculas y espacios y devuelve null si no existe", () =>
                withBackend(async ({ userRepository }) => {
                    const stored = await userRepository.findByEmail("  DEMO@Example.TEST ");
                    assert.equal(stored?.id, DEMO_USER_ID);
                    assert.equal(await userRepository.findByEmail("nobody@example.test"), null);
                }));

            void test("findByIds devuelve los usuarios existentes e ignora desconocidos, no UUID y repetidos", () =>
                withBackend(async ({ userRepository }) => {
                    const found = await userRepository.findByIds([
                        DEMO_USER_ID,
                        DEMO_USER_ID,
                        randomUUID(),
                        NOT_A_UUID,
                    ]);
                    assert.deepEqual(
                        found.map((user) => user.id),
                        [DEMO_USER_ID],
                    );
                    assert.deepEqual(await userRepository.findByIds([]), []);
                }));

            void test("guardar otro usuario con el mismo correo lanza UniqueConstraintViolationError", () =>
                withBackend(async ({ userRepository }) => {
                    const duplicate = User.create({
                        id: randomUUID(),
                        email: "DEMO@example.test",
                        passwordHash: "x",
                        name: "Dup",
                    });
                    await assert.rejects(userRepository.save(duplicate), UniqueConstraintViolationError);
                    assert.equal(await userRepository.findById(duplicate.id), null);
                }));

            void test("N95 R10, R14: el vínculo con Google se conserva, se busca por identificador y es único", () =>
                withBackend(async ({ userRepository }) => {
                    const linkedAt = new Date("2026-12-27T10:00:00.000Z");
                    const google = { subject: "sub-contrato", email: "g@example.test", linkedAt };
                    const linked = User.create({
                        id: randomUUID(),
                        email: "solo-google@example.test",
                        passwordHash: null,
                        name: "Solo Google",
                    }).linkGoogle(google);
                    await userRepository.save(linked);
                    const stored = await userRepository.findByGoogleSubject("sub-contrato");
                    assert.equal(stored?.id, linked.id);
                    assert.equal(stored.passwordHash, null);
                    assert.deepEqual(stored.google, google);
                    assert.equal(await userRepository.findByGoogleSubject("otro"), null);

                    const second = User.create({
                        id: randomUUID(),
                        email: "segunda@example.test",
                        passwordHash: "h",
                        name: "Otra",
                    }).linkGoogle(google);
                    await assert.rejects(userRepository.save(second), UniqueConstraintViolationError);

                    await userRepository.save(stored.unlinkGoogle());
                    assert.equal((await userRepository.findById(linked.id))?.google, null);
                    assert.equal(await userRepository.findByGoogleSubject("sub-contrato"), null);
                }));

            void test("el rol de administrador se conserva ida y vuelta y Miembro es el valor por defecto", () =>
                withBackend(async ({ userRepository }) => {
                    const admin = User.create({
                        id: randomUUID(),
                        email: "admin-role@example.test",
                        passwordHash: "x",
                        name: "Admin",
                        role: UserRole.SYSTEM_ADMIN,
                    });
                    await userRepository.save(admin);
                    assert.equal((await userRepository.findById(admin.id))?.role, UserRole.SYSTEM_ADMIN);
                    assert.equal((await userRepository.findById(DEMO_USER_ID))?.role, UserRole.MEMBER);
                }));

            void test("findByEmail devuelve el rol y guardar de nuevo lo actualiza", () =>
                withBackend(async ({ userRepository }) => {
                    const demo = await userRepository.findByEmail("demo@example.test");
                    assert.ok(demo);
                    assert.equal(demo.role, UserRole.MEMBER);
                    await userRepository.save(
                        User.restore({
                            id: demo.id,
                            email: demo.email,
                            passwordHash: demo.passwordHash,
                            name: demo.name,
                            createdAt: demo.createdAt,
                            role: UserRole.SYSTEM_ADMIN,
                        }),
                    );
                    assert.equal((await userRepository.findByEmail("demo@example.test"))?.role, UserRole.SYSTEM_ADMIN);
                }));

            void test("save conserva y relee cada uno de los tres roles", () =>
                withBackend(async ({ userRepository }) => {
                    for (const role of Object.values(UserRole)) {
                        const user = User.create({
                            id: randomUUID(),
                            email: `${role.toLowerCase()}@example.test`,
                            passwordHash: "x",
                            name: role,
                            role,
                        });
                        await userRepository.save(user);
                        assert.equal((await userRepository.findById(user.id))?.role, role);
                    }
                }));

            void test("list pagina con total correcto, última página parcial y página fuera de rango vacía", () =>
                withBackend(async ({ userRepository }) => {
                    await saveUsers(userRepository, 5);
                    const base = { limit: 3, sortBy: "email", order: "asc" } as const;
                    const first = await userRepository.list({ ...base, page: 1 });
                    const second = await userRepository.list({ ...base, page: 2 });
                    const third = await userRepository.list({ ...base, page: 3 });
                    assert.deepEqual([first.items.length, first.total], [3, 7]);
                    assert.deepEqual([second.items.length, second.total], [3, 7]);
                    assert.deepEqual([third.items.length, third.total], [1, 7]);
                    const ids = [...first.items, ...second.items, ...third.items].map((user) => user.id);
                    assert.equal(new Set(ids).size, 7);
                    const beyond = await userRepository.list({ ...base, page: 4 });
                    assert.deepEqual([beyond.items, beyond.total], [[], 7]);
                }));

            void test("list ordena por email y por name en ambos sentidos", () =>
                withBackend(async ({ userRepository }) => {
                    await saveUsers(userRepository, 3);
                    const emails = (await userRepository.list({ page: 1, limit: 50, sortBy: "email", order: "asc" }))
                        .items;
                    assert.deepEqual(
                        emails.map((user) => user.email.toString()),
                        [
                            "demo@example.test",
                            "other@example.test",
                            "user0@example.test",
                            "user1@example.test",
                            "user2@example.test",
                        ],
                    );
                    const emailsDesc = await userRepository.list({
                        page: 1,
                        limit: 50,
                        sortBy: "email",
                        order: "desc",
                    });
                    assert.deepEqual(
                        emailsDesc.items.map((user) => user.id),
                        emails.map((user) => user.id).reverse(),
                    );
                    const names = await userRepository.list({ page: 1, limit: 50, sortBy: "name", order: "asc" });
                    assert.deepEqual(
                        names.items.map((user) => user.name),
                        ["Demo", "Other", "usera0", "usera1", "usera2"],
                    );
                    const namesDesc = await userRepository.list({ page: 1, limit: 50, sortBy: "name", order: "desc" });
                    assert.deepEqual(
                        namesDesc.items.map((user) => user.name),
                        ["usera2", "usera1", "usera0", "Other", "Demo"],
                    );
                }));

            void test("list ordena por createdAt con desempate estable por id", () =>
                withBackend(async ({ userRepository }) => {
                    const at = new Date("2026-01-01T00:00:00.000Z");
                    const ids = [
                        "c0000000-0000-4000-8000-000000000003",
                        "c0000000-0000-4000-8000-000000000001",
                        "c0000000-0000-4000-8000-000000000002",
                    ];
                    for (const [index, id] of ids.entries()) {
                        await userRepository.save(
                            User.restore({
                                id,
                                email: Email.create(`tie${String(index)}@example.test`),
                                passwordHash: "x",
                                name: `tie${String(index)}`,
                                createdAt: at,
                            }),
                        );
                    }
                    const newest = await userRepository.list({
                        page: 1,
                        limit: 50,
                        sortBy: "createdAt",
                        order: "desc",
                    });
                    const tied = newest.items.filter((user) => ids.includes(user.id)).map((user) => user.id);
                    assert.deepEqual(tied, [...ids].sort());
                    const oldest = await userRepository.list({ page: 1, limit: 50, sortBy: "createdAt", order: "asc" });
                    assert.deepEqual(
                        oldest.items.filter((user) => ids.includes(user.id)).map((user) => user.id),
                        [...ids].sort(),
                    );
                    assert.ok(
                        oldest.items[0].createdAt.getTime() <=
                            oldest.items[oldest.items.length - 1].createdAt.getTime(),
                    );
                }));

            void test("lockIdsByRole devuelve solo los ids de ese rol ordenados y vacío si no hay ninguno", () =>
                withBackend(async ({ userRepository, unitOfWork }) => {
                    const adminIds = [randomUUID(), randomUUID(), randomUUID()];
                    for (const [index, id] of adminIds.entries()) {
                        await userRepository.save(
                            User.create({
                                id,
                                email: `boss${String(index)}@example.test`,
                                passwordHash: "x",
                                name: "Boss",
                                role: UserRole.SYSTEM_ADMIN,
                            }),
                        );
                    }
                    const locked = await unitOfWork.run(() => userRepository.lockIdsByRole(UserRole.SYSTEM_ADMIN));
                    assert.deepEqual(locked, [...adminIds].sort());
                    const members = await unitOfWork.run(() => userRepository.lockIdsByRole(UserRole.MEMBER));
                    assert.deepEqual(members, [DEMO_USER_ID, OTHER_USER_ID].sort());
                    assert.deepEqual(await unitOfWork.run(() => userRepository.lockIdsByRole(UserRole.READER)), []);
                }));

            void test("guardar dos veces el mismo usuario es idempotente", () =>
                withBackend(async ({ userRepository }) => {
                    const demo = await userRepository.findById(DEMO_USER_ID);
                    assert.ok(demo);
                    await userRepository.save(demo);
                    assert.equal((await userRepository.findById(DEMO_USER_ID))?.name, "Demo");
                }));
        });

        void describe("accounts", () => {
            void test("round-trip de cuenta de crédito con saldo negativo, límite y corte", () =>
                withBackend(async ({ accountRepository }) => {
                    const account = newAccount({ type: AccountType.CREDIT, name: HOSTILE_TEXT });
                    account.applyMovement(MovementType.EXPENSE, Money.fromCents(50_000));
                    account.applyMovement(MovementType.INCOME, Money.fromCents(80_000));
                    await accountRepository.save(account);
                    const found = await accountRepository.findById(account.id);
                    assert.ok(found);
                    assert.equal(found.userId, DEMO_USER_ID);
                    assert.equal(found.name, HOSTILE_TEXT);
                    assert.equal(found.type, AccountType.CREDIT);
                    assert.equal(found.currentBalance.amountInCents, -30_000);
                    assert.equal(found.creditLimit?.amountInCents, 100_000);
                    assert.equal(found.availableCredit?.amountInCents, 100_000);
                    assert.equal(found.cutOffDay, 15);
                    assert.equal(found.createdAt.getTime(), account.createdAt.getTime());
                }));

            void test("round-trip de paymentDueDays con aislamiento de la copia y su borrado", () =>
                withBackend(async ({ accountRepository }) => {
                    const account = newAccount({ type: AccountType.CREDIT, paymentDueDays: 20 });
                    await accountRepository.save(account);
                    const found = await accountRepository.findById(account.id);
                    assert.ok(found);
                    assert.equal(found.paymentDueDays, 20);
                    assert.equal((await accountRepository.findByUser(DEMO_USER_ID))[0].paymentDueDays, 20);
                    const batch = await accountRepository.findCreditWithCutOff({ afterId: null, limit: 10 });
                    assert.equal(batch.find((candidate) => candidate.id === account.id)?.paymentDueDays, 20);
                    await accountRepository.save(found.update({ name: found.name, paymentDueDays: null }));
                    assert.equal((await accountRepository.findById(account.id))?.paymentDueDays, null);
                }));

            void test("round-trip de cuenta de débito sin límite ni corte", () =>
                withBackend(async ({ accountRepository }) => {
                    const account = newAccount({ type: AccountType.CASH });
                    await accountRepository.save(account);
                    const found = await accountRepository.findById(account.id);
                    assert.ok(found);
                    assert.equal(found.creditLimit, null);
                    assert.equal(found.cutOffDay, null);
                    assert.equal(found.paymentDueDays, null);
                    assert.equal(found.availableCredit, null);
                }));

            void test("save es upsert y no cambia la posición de la lista", () =>
                withBackend(async ({ accountRepository }) => {
                    const first = newAccount({ name: "Primera" });
                    const second = newAccount({ name: "Segunda" });
                    await accountRepository.save(first);
                    await accountRepository.save(second);
                    first.applyMovement(MovementType.INCOME, Money.fromCents(700));
                    await accountRepository.save(first);

                    const listed = await accountRepository.findByUser(DEMO_USER_ID);
                    assert.deepEqual(
                        listed.map((account) => account.id),
                        [first.id, second.id],
                    );
                    assert.equal(listed[0]?.currentBalance.amountInCents, 700);
                }));

            void test("findByUser filtra por dueño y devuelve [] sin filas o con id no UUID", () =>
                withBackend(async ({ accountRepository }) => {
                    assert.deepEqual(await accountRepository.findByUser(DEMO_USER_ID), []);
                    assert.deepEqual(await accountRepository.findByUser(NOT_A_UUID), []);
                    const mine = newAccount();
                    await accountRepository.save(mine);
                    await accountRepository.save(newAccount({ userId: OTHER_USER_ID }));
                    assert.deepEqual(
                        (await accountRepository.findByUser(DEMO_USER_ID)).map((account) => account.id),
                        [mine.id],
                    );
                }));

            void test("N81 R11: findOwnerIds devuelve el dueno de cada cuenta pedida en una sola lectura y omite ids ajenos o no UUID", () =>
                withBackend(async ({ accountRepository }) => {
                    const mine = newAccount();
                    const theirs = newAccount({ userId: OTHER_USER_ID });
                    await accountRepository.save(mine);
                    await accountRepository.save(theirs);
                    const owners = await accountRepository.findOwnerIds([mine.id, theirs.id, randomUUID(), NOT_A_UUID]);
                    assert.deepEqual(
                        [...owners.entries()].sort(),
                        [
                            [mine.id, DEMO_USER_ID],
                            [theirs.id, OTHER_USER_ID],
                        ].sort(),
                    );
                    assert.equal((await accountRepository.findOwnerIds([])).size, 0);
                }));

            void test("findCreditWithCutOff devuelve tarjetas con corte de todos los usuarios, por id y por lotes", () =>
                withBackend(async ({ accountRepository }) => {
                    const credits = [
                        newAccount({ type: AccountType.CREDIT }),
                        newAccount({ type: AccountType.CREDIT, userId: OTHER_USER_ID, cutOffDay: 31 }),
                        newAccount({ type: AccountType.CREDIT }),
                        newAccount({ type: AccountType.CREDIT, userId: OTHER_USER_ID }),
                    ];
                    for (const account of [
                        ...credits,
                        newAccount({ type: AccountType.DEBIT, cutOffDay: 10 }),
                        newAccount({ type: AccountType.CASH }),
                    ]) {
                        await accountRepository.save(account);
                    }
                    const expected = credits.map((account) => account.id).sort();
                    const all = await accountRepository.findCreditWithCutOff({ afterId: null, limit: 1000 });
                    assert.deepEqual(
                        all.map((account) => account.id),
                        expected,
                    );
                    const pages: string[][] = [];
                    let afterId: string | null = null;
                    for (;;) {
                        const batch = await accountRepository.findCreditWithCutOff({ afterId, limit: 3 });
                        pages.push(batch.map((account) => account.id));
                        if (batch.length < 3) break;
                        afterId = batch[batch.length - 1].id;
                    }
                    assert.deepEqual(pages, [expected.slice(0, 3), expected.slice(3)]);
                    assert.deepEqual(
                        await accountRepository.findCreditWithCutOff({ afterId: expected[3], limit: 3 }),
                        [],
                    );
                }));

            void test("findCreditWithCutOff rechaza limites y afterId invalidos con RangeError", () =>
                withBackend(async ({ accountRepository }) => {
                    for (const limit of [0, -1, 1001, 1.5, Number.NaN]) {
                        await assert.rejects(
                            Promise.resolve().then(() =>
                                accountRepository.findCreditWithCutOff({ afterId: null, limit }),
                            ),
                            RangeError,
                            String(limit),
                        );
                    }
                    await assert.rejects(
                        Promise.resolve().then(() =>
                            accountRepository.findCreditWithCutOff({ afterId: NOT_A_UUID, limit: 10 }),
                        ),
                        RangeError,
                    );
                }));

            void test("findById desconocido o no UUID devuelve null", () =>
                withBackend(async ({ accountRepository }) => {
                    assert.equal(await accountRepository.findById(randomUUID()), null);
                    assert.equal(await accountRepository.findById(NOT_A_UUID), null);
                }));

            void test("delete elimina y un id inexistente o no UUID no falla", () =>
                withBackend(async ({ accountRepository }) => {
                    const account = newAccount();
                    await accountRepository.save(account);
                    await accountRepository.delete(account.id);
                    assert.equal(await accountRepository.findById(account.id), null);
                    await accountRepository.delete(account.id);
                    await accountRepository.delete(randomUUID());
                    await accountRepository.delete(NOT_A_UUID);
                }));

            void test("mutar la cuenta devuelta sin save no altera lo almacenado", () =>
                withBackend(async ({ accountRepository }) => {
                    const account = newAccount();
                    await accountRepository.save(account);
                    const copy = await accountRepository.findById(account.id);
                    assert.ok(copy);
                    copy.applyMovement(MovementType.INCOME, Money.fromCents(999));
                    assert.equal((await accountRepository.findById(account.id))?.currentBalance.amountInCents, 0);
                }));
        });

        void describe("movements", () => {
            void test("round-trip de gasto con categoría, compra MSI y fechas al milisegundo", () =>
                withBackend(async ({ accountRepository, movementRepository, installmentPurchaseRepository }) => {
                    const account = newAccount();
                    await accountRepository.save(account);
                    const purchase = newPurchase(account.id);
                    await installmentPurchaseRepository.save(purchase);
                    const movement = Movement.create({
                        id: randomUUID(),
                        accountId: account.id,
                        type: MovementType.EXPENSE,
                        amountInCents: 1_234,
                        category: MovementCategory.ENTERTAINMENT,
                        description: HOSTILE_TEXT,
                        date: new Date("2026-05-06T07:08:09.123Z"),
                        createdAt: new Date("2026-05-06T07:08:09.456Z"),
                        installmentPurchaseId: purchase.id,
                    });
                    await movementRepository.save(movement);
                    const found = await movementRepository.findById(movement.id);
                    assert.ok(found);
                    assert.equal(found.accountId, account.id);
                    assert.equal(found.destinationAccountId, null);
                    assert.equal(found.type, MovementType.EXPENSE);
                    assert.equal(found.amount.amountInCents, 1_234);
                    assert.equal(found.category, MovementCategory.ENTERTAINMENT);
                    assert.equal(found.description, HOSTILE_TEXT);
                    assert.equal(found.date.toISOString(), "2026-05-06T07:08:09.123Z");
                    assert.equal(found.createdAt.toISOString(), "2026-05-06T07:08:09.456Z");
                    assert.equal(found.installmentPurchaseId, purchase.id);
                }));

            void test("round-trip de transferencia con destino y sin categoría", () =>
                withBackend(async ({ accountRepository, movementRepository }) => {
                    const from = newAccount();
                    const to = newAccount();
                    await accountRepository.save(from);
                    await accountRepository.save(to);
                    const transfer = newMovement(from.id, { type: MovementType.TRANSFER, destinationAccountId: to.id });
                    await movementRepository.save(transfer);
                    const found = await movementRepository.findById(transfer.id);
                    assert.ok(found);
                    assert.equal(found.type, MovementType.TRANSFER);
                    assert.equal(found.destinationAccountId, to.id);
                    assert.equal(found.category, null);
                }));

            void test("findByAccount incluye origen y destino una sola vez, en orden de inserción", () =>
                withBackend(async ({ accountRepository, movementRepository }) => {
                    const from = newAccount();
                    const to = newAccount();
                    await accountRepository.save(from);
                    await accountRepository.save(to);
                    const expense = newMovement(from.id);
                    const transfer = newMovement(from.id, { type: MovementType.TRANSFER, destinationAccountId: to.id });
                    const income = newMovement(to.id, { type: MovementType.INCOME });
                    await movementRepository.save(expense);
                    await movementRepository.save(transfer);
                    await movementRepository.save(income);
                    await movementRepository.save(expense);

                    assert.deepEqual(
                        (await movementRepository.findByAccount(from.id)).map((movement) => movement.id),
                        [expense.id, transfer.id],
                    );
                    assert.deepEqual(
                        (await movementRepository.findByAccount(to.id)).map((movement) => movement.id),
                        [transfer.id, income.id],
                    );
                }));

            void test("listas vacías y ids no UUID", () =>
                withBackend(async ({ movementRepository }) => {
                    assert.deepEqual(await movementRepository.findByAccount(randomUUID()), []);
                    assert.deepEqual(await movementRepository.findByAccount(NOT_A_UUID), []);
                    assert.equal(await movementRepository.findById(randomUUID()), null);
                    assert.equal(await movementRepository.findById(NOT_A_UUID), null);
                }));

            void test("search ordena por cada campo con desempate por inserción y pagina con total constante", () =>
                withBackend(async ({ accountRepository, movementRepository }) => {
                    const account = newAccount();
                    await accountRepository.save(account);
                    const specs = [
                        { amount: 300, date: "2026-03-01T00:00:00.000Z", created: "2026-03-01T00:00:00.000Z" },
                        { amount: 100, date: "2026-03-01T00:00:00.000Z", created: "2026-03-02T00:00:00.000Z" },
                        { amount: 300, date: "2026-02-01T00:00:00.000Z", created: "2026-03-02T00:00:00.000Z" },
                        { amount: 200, date: "2026-04-01T00:00:00.000Z", created: "2026-01-01T00:00:00.000Z" },
                    ];
                    const saved: Movement[] = [];
                    for (const spec of specs) {
                        const movement = Movement.create({
                            id: randomUUID(),
                            accountId: account.id,
                            type: MovementType.EXPENSE,
                            amountInCents: spec.amount,
                            category: MovementCategory.GROCERIES,
                            description: "m",
                            date: new Date(spec.date),
                            createdAt: new Date(spec.created),
                        });
                        await movementRepository.save(movement);
                        saved.push(movement);
                    }
                    const [a, b, c, d] = saved.map((movement) => movement.id);
                    const ids = async (query: Partial<Parameters<typeof movementRepository.search>[1]>) =>
                        (await movementRepository.search(account.id, { page: 1, limit: 10, ...query })).items.map(
                            (movement) => movement.id,
                        );

                    assert.deepEqual(await ids({}), [d, b, a, c]);
                    assert.deepEqual(await ids({ sortBy: "date", order: "asc" }), [c, a, b, d]);
                    assert.deepEqual(await ids({ sortBy: "amountInCents", order: "asc" }), [b, d, a, c]);
                    assert.deepEqual(await ids({ sortBy: "amountInCents", order: "desc" }), [c, a, d, b]);
                    assert.deepEqual(await ids({ sortBy: "createdAt", order: "asc" }), [d, a, b, c]);
                    assert.deepEqual(await ids({ sortBy: "createdAt", order: "desc" }), [c, b, a, d]);
                    assert.deepEqual(await ids({ sortBy: "id", order: "asc" }), [...saved.map((m) => m.id)].sort());

                    const second = await movementRepository.search(account.id, { page: 2, limit: 3 });
                    assert.deepEqual(
                        second.items.map((movement) => movement.id),
                        [c],
                    );
                    assert.equal(second.total, 4);
                    const beyond = await movementRepository.search(account.id, { page: 5, limit: 3 });
                    assert.deepEqual(beyond, { items: [], total: 4 });
                }));

            void test("search filtra por tipo, categoría y [from, to) e incluye transferencias recibidas", () =>
                withBackend(async ({ accountRepository, movementRepository }) => {
                    const from = newAccount();
                    const to = newAccount();
                    await accountRepository.save(from);
                    await accountRepository.save(to);
                    const make = (
                        accountId: string,
                        type: MovementType,
                        date: string,
                        category: MovementCategory | null,
                        destinationAccountId?: string,
                    ) =>
                        Movement.create({
                            id: randomUUID(),
                            accountId,
                            destinationAccountId,
                            type,
                            amountInCents: 100,
                            category,
                            description: "m",
                            date: new Date(date),
                        });
                    const food = make(
                        from.id,
                        MovementType.EXPENSE,
                        "2026-05-01T00:00:00.000Z",
                        MovementCategory.GROCERIES,
                    );
                    const fun = make(
                        from.id,
                        MovementType.EXPENSE,
                        "2026-05-02T00:00:00.000Z",
                        MovementCategory.ENTERTAINMENT,
                    );
                    const transfer = make(from.id, MovementType.TRANSFER, "2026-05-03T00:00:00.000Z", null, to.id);
                    const salary = make(to.id, MovementType.INCOME, "2026-05-04T00:00:00.000Z", MovementCategory.OTHER);
                    for (const movement of [food, fun, transfer, salary]) await movementRepository.save(movement);
                    const ids = async (
                        accountId: string,
                        query: Partial<Parameters<typeof movementRepository.search>[1]>,
                    ) =>
                        (
                            await movementRepository.search(accountId, { page: 1, limit: 10, order: "asc", ...query })
                        ).items.map((movement) => movement.id);

                    assert.deepEqual(await ids(from.id, { type: MovementType.EXPENSE }), [food.id, fun.id]);
                    assert.deepEqual(await ids(from.id, { category: MovementCategory.ENTERTAINMENT }), [fun.id]);
                    assert.deepEqual(await ids(to.id, { type: MovementType.TRANSFER }), [transfer.id]);
                    assert.deepEqual(await ids(to.id, {}), [transfer.id, salary.id]);
                    assert.deepEqual(await ids(from.id, { from: food.date, to: transfer.date }), [food.id, fun.id]);
                    assert.deepEqual(
                        await ids(from.id, { type: MovementType.EXPENSE, from: fun.date, to: transfer.date }),
                        [fun.id],
                    );
                    assert.deepEqual(await ids(from.id, { type: MovementType.INCOME }), []);
                    assert.deepEqual(
                        await movementRepository.search(from.id, { page: 1, limit: 10, type: MovementType.INCOME }),
                        {
                            items: [],
                            total: 0,
                        },
                    );
                }));

            void test("searchByAccounts une varias cuentas, devuelve la transferencia una vez, filtra y desempata por inserción", () =>
                withBackend(async ({ accountRepository, movementRepository }) => {
                    const first = newAccount();
                    const second = newAccount();
                    const outside = newAccount();
                    for (const account of [first, second, outside]) await accountRepository.save(account);
                    const make = (accountId: string, type: MovementType, date: string, destinationAccountId?: string) =>
                        Movement.create({
                            id: randomUUID(),
                            accountId,
                            destinationAccountId,
                            type,
                            amountInCents: 100,
                            category: type === MovementType.TRANSFER ? null : MovementCategory.GROCERIES,
                            description: "m",
                            date: new Date(date),
                        });
                    const a = make(first.id, MovementType.EXPENSE, "2026-05-01T00:00:00.000Z");
                    const b = make(second.id, MovementType.EXPENSE, "2026-05-01T00:00:00.000Z");
                    const crossing = make(first.id, MovementType.TRANSFER, "2026-05-02T00:00:00.000Z", second.id);
                    const incoming = make(outside.id, MovementType.TRANSFER, "2026-05-03T00:00:00.000Z", first.id);
                    const foreign = make(outside.id, MovementType.EXPENSE, "2026-05-04T00:00:00.000Z");
                    for (const movement of [a, b, crossing, incoming, foreign]) await movementRepository.save(movement);
                    const ids = async (
                        accountIds: string[],
                        query: Partial<Parameters<typeof movementRepository.searchByAccounts>[1]> = {},
                    ) =>
                        (
                            await movementRepository.searchByAccounts(accountIds, {
                                page: 1,
                                limit: 10,
                                order: "asc",
                                ...query,
                            })
                        ).items.map((movement) => movement.id);

                    assert.deepEqual(await ids([first.id, second.id]), [a.id, b.id, crossing.id, incoming.id]);
                    assert.deepEqual(await ids([second.id]), [b.id, crossing.id]);
                    assert.deepEqual(await ids([first.id, second.id], { order: "desc" }), [
                        incoming.id,
                        crossing.id,
                        b.id,
                        a.id,
                    ]);
                    assert.deepEqual(await ids([first.id, second.id], { type: MovementType.TRANSFER }), [
                        crossing.id,
                        incoming.id,
                    ]);
                    assert.deepEqual(await ids([first.id, second.id], { from: crossing.date, to: incoming.date }), [
                        crossing.id,
                    ]);
                    assert.deepEqual(await ids([first.id, NOT_A_UUID, randomUUID()]), [a.id, crossing.id, incoming.id]);
                    const pageTwo = await movementRepository.searchByAccounts([first.id, second.id], {
                        page: 2,
                        limit: 3,
                        order: "asc",
                    });
                    assert.deepEqual(
                        pageTwo.items.map((movement) => movement.id),
                        [incoming.id],
                    );
                    assert.equal(pageTwo.total, 4);
                    assert.deepEqual(await movementRepository.searchByAccounts([], { page: 1, limit: 10 }), {
                        items: [],
                        total: 0,
                    });
                    assert.deepEqual(await movementRepository.searchByAccounts([NOT_A_UUID], { page: 1, limit: 10 }), {
                        items: [],
                        total: 0,
                    });
                }));

            void test("q busca la subcadena literal sin distinguir mayúsculas ni acentos, con comodines, barra, comilla y vacíos", () =>
                withBackend(async ({ accountRepository, movementRepository }) => {
                    const account = newAccount();
                    const outside = newAccount();
                    for (const item of [account, outside]) await accountRepository.save(item);
                    const descriptions = [
                        "Nómina diciembre",
                        "NÓMINA extra",
                        "Ñandú",
                        "100% real",
                        "a_b",
                        "axb",
                        "C:\\dir\\x",
                        "O'Brien",
                        "'; DROP TABLE movements; --",
                        "",
                        "super Walmart",
                    ];
                    const saved = new Map<string, string>();
                    for (const [index, description] of descriptions.entries()) {
                        const movement = Movement.create({
                            id: randomUUID(),
                            accountId: account.id,
                            type: MovementType.EXPENSE,
                            amountInCents: 100 + index,
                            category: MovementCategory.GROCERIES,
                            description,
                            date: new Date(`2026-05-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`),
                        });
                        saved.set(description, movement.id);
                        await movementRepository.save(movement);
                    }
                    await movementRepository.save(
                        Movement.create({
                            id: randomUUID(),
                            accountId: outside.id,
                            type: MovementType.EXPENSE,
                            amountInCents: 1,
                            category: MovementCategory.GROCERIES,
                            description: "nómina ajena",
                            date: new Date("2026-05-01T00:00:00.000Z"),
                        }),
                    );
                    const found = async (q: string, ids: string[] = [account.id]) =>
                        (
                            await movementRepository.searchByAccounts(ids, { page: 1, limit: 50, order: "asc", q })
                        ).items.map((movement) => movement.description);
                    const single = async (q: string) =>
                        (
                            await movementRepository.search(account.id, { page: 1, limit: 50, order: "asc", q })
                        ).items.map((movement) => movement.description);

                    assert.deepEqual(await found("nómina"), ["Nómina diciembre", "NÓMINA extra"]);
                    assert.deepEqual(await single("nómina"), ["Nómina diciembre", "NÓMINA extra"]);
                    assert.deepEqual(await found("extra"), ["NÓMINA extra"]);
                    assert.deepEqual(await found("SUPER"), ["super Walmart"]);
                    assert.deepEqual(await found("mart"), ["super Walmart"]);
                    assert.deepEqual(await found("ñANDÚ"), ["Ñandú"]);
                    assert.deepEqual(await found("%"), ["100% real"]);
                    assert.deepEqual(await found("_"), ["a_b"]);
                    assert.deepEqual(await found("a_b"), ["a_b"]);
                    assert.deepEqual(await found("\\"), ["C:\\dir\\x"]);
                    assert.deepEqual(await found("o'brien"), ["O'Brien"]);
                    assert.deepEqual(await found("'; DROP TABLE movements; --"), ["'; DROP TABLE movements; --"]);
                    assert.deepEqual(await found("nomina"), ["Nómina diciembre", "NÓMINA extra"]);
                    assert.deepEqual(await found("\u0301"), []);
                    assert.deepEqual(await found("zzz"), []);
                    assert.equal(
                        (await movementRepository.searchByAccounts([account.id], { page: 1, limit: 50 })).total,
                        descriptions.length,
                    );
                    const combined = await movementRepository.searchByAccounts([account.id], {
                        page: 1,
                        limit: 50,
                        q: "nómina",
                        from: new Date("2026-05-02T00:00:00.000Z"),
                    });
                    assert.deepEqual(
                        combined.items.map((movement) => movement.description),
                        ["NÓMINA extra"],
                    );
                    assert.equal(combined.total, 1);
                }));

            void test("q ignora acentos en NFC y NFD, distingue la ñ y coincide en search, searchByAccounts y totals", () =>
                withBackend(async ({ accountRepository, movementRepository }) => {
                    const account = newAccount();
                    await accountRepository.save(account);
                    const descriptions = [
                        "Préstamo a Luis",
                        "Prestamo pagado",
                        "Préstamo en NFD".normalize("NFD"),
                        "Pingüino",
                        "Año nuevo",
                        "Ano viejo",
                        "Ñandú".normalize("NFD"),
                        "100% crédito",
                    ];
                    for (const [index, description] of descriptions.entries()) {
                        await movementRepository.save(
                            Movement.create({
                                id: randomUUID(),
                                accountId: account.id,
                                type: MovementType.EXPENSE,
                                amountInCents: 100 + index,
                                category: MovementCategory.GROCERIES,
                                description,
                                date: new Date(`2026-05-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`),
                            }),
                        );
                    }
                    const loans = descriptions.slice(0, 3);
                    for (const [q, expected] of [
                        ["prestamo", loans],
                        ["préstamo", loans],
                        ["PRÉSTAMO", loans],
                        ["préstamo".normalize("NFD"), loans],
                        ["pinguino", ["Pingüino"]],
                        ["ano", ["Ano viejo"]],
                        ["año", ["Año nuevo"]],
                        ["año".normalize("NFD"), ["Año nuevo"]],
                        ["ñandu", [descriptions[6]]],
                        ["ÑANDÚ", [descriptions[6]]],
                        ["nandu", []],
                        ["100% credito", ["100% crédito"]],
                        ["é%", []],
                        ["\u0301", []],
                        ["\u0301\u0308", []],
                    ] as const) {
                        const query = { page: 1, limit: 50, order: "asc", q } as const;
                        const listed = await movementRepository.searchByAccounts([account.id], query);
                        assert.deepEqual(
                            listed.items.map((movement) => movement.description),
                            expected,
                            q,
                        );
                        assert.equal(listed.total, expected.length, q);
                        const single = await movementRepository.search(account.id, query);
                        assert.deepEqual(
                            single.items.map((movement) => movement.description),
                            expected,
                            q,
                        );
                        assert.equal(single.total, expected.length, q);
                        const totals = await movementRepository.totals([account.id], { q });
                        assert.equal(totals.expenseCount, expected.length, q);
                        assert.equal(
                            totals.expenseInCents,
                            listed.items.reduce((sum, movement) => sum + movement.amount.amountInCents, 0),
                            q,
                        );
                    }
                }));

            void test("totals suma y cuenta por tipo con el mismo filtro, cuenta la transferencia una vez y da ceros sin coincidencias", () =>
                withBackend(async ({ accountRepository, movementRepository }) => {
                    const first = newAccount();
                    const second = newAccount();
                    const outside = newAccount();
                    for (const account of [first, second, outside]) await accountRepository.save(account);
                    const make = (props: {
                        accountId: string;
                        type: MovementType;
                        cents: number;
                        date: string;
                        description?: string;
                        destinationAccountId?: string;
                    }) =>
                        Movement.create({
                            id: randomUUID(),
                            accountId: props.accountId,
                            destinationAccountId: props.destinationAccountId,
                            type: props.type,
                            amountInCents: props.cents,
                            category: props.type === MovementType.TRANSFER ? null : MovementCategory.GROCERIES,
                            description: props.description ?? "m",
                            date: new Date(props.date),
                        });
                    const movements = [
                        make({
                            accountId: first.id,
                            type: MovementType.INCOME,
                            cents: 100_000,
                            date: "2026-05-01T00:00:00.000Z",
                            description: "Nómina",
                        }),
                        make({
                            accountId: first.id,
                            type: MovementType.EXPENSE,
                            cents: 25_000,
                            date: "2026-05-02T00:00:00.000Z",
                            description: "Super Walmart",
                        }),
                        make({
                            accountId: second.id,
                            type: MovementType.EXPENSE,
                            cents: 9_900,
                            date: "2026-05-03T00:00:00.000Z",
                            description: "super barrio",
                        }),
                        make({
                            accountId: first.id,
                            type: MovementType.TRANSFER,
                            cents: 30_000,
                            date: "2026-05-04T00:00:00.000Z",
                            destinationAccountId: second.id,
                        }),
                        make({
                            accountId: outside.id,
                            type: MovementType.TRANSFER,
                            cents: 700,
                            date: "2026-05-05T00:00:00.000Z",
                            destinationAccountId: first.id,
                        }),
                        make({
                            accountId: outside.id,
                            type: MovementType.EXPENSE,
                            cents: 5_000_000,
                            date: "2026-05-06T00:00:00.000Z",
                            description: "super ajeno",
                        }),
                    ];
                    for (const movement of movements) await movementRepository.save(movement);
                    const both = [first.id, second.id];

                    assert.deepEqual(await movementRepository.totals(both, {}), {
                        incomeInCents: 100_000,
                        expenseInCents: 34_900,
                        transferInCents: 30_700,
                        incomeCount: 1,
                        expenseCount: 2,
                        transferCount: 2,
                    });
                    assert.deepEqual(await movementRepository.totals(both, { q: "SUPER" }), {
                        incomeInCents: 0,
                        expenseInCents: 34_900,
                        transferInCents: 0,
                        incomeCount: 0,
                        expenseCount: 2,
                        transferCount: 0,
                    });
                    assert.deepEqual(await movementRepository.totals(both, { type: MovementType.TRANSFER }), {
                        incomeInCents: 0,
                        expenseInCents: 0,
                        transferInCents: 30_700,
                        incomeCount: 0,
                        expenseCount: 0,
                        transferCount: 2,
                    });
                    const ranged = await movementRepository.totals([second.id], {
                        from: new Date("2026-05-03T00:00:00.000Z"),
                        to: new Date("2026-05-04T00:00:00.000Z"),
                    });
                    assert.deepEqual([ranged.expenseInCents, ranged.expenseCount, ranged.transferCount], [9_900, 1, 0]);
                    const crossing = await movementRepository.totals([second.id], {});
                    assert.deepEqual([crossing.transferInCents, crossing.transferCount], [30_000, 1]);
                    const empty = {
                        incomeInCents: 0,
                        expenseInCents: 0,
                        transferInCents: 0,
                        incomeCount: 0,
                        expenseCount: 0,
                        transferCount: 0,
                    };
                    assert.deepEqual(await movementRepository.totals(both, { q: "no existe" }), empty);
                    assert.deepEqual(await movementRepository.totals([], {}), empty);
                    assert.deepEqual(await movementRepository.totals([NOT_A_UUID, randomUUID()], {}), empty);
                    const searched = await movementRepository.searchByAccounts(both, {
                        page: 1,
                        limit: 50,
                        q: "super",
                    });
                    assert.equal(searched.total, 2);
                }));

            void test("findByAccountsInBand acota por [from, to), ordena por fecha e inserción y respeta el tope", () =>
                withBackend(async ({ accountRepository, movementRepository }) => {
                    const card = newAccount();
                    const source = newAccount();
                    const other = newAccount();
                    for (const account of [card, source, other]) await accountRepository.save(account);
                    const make = (accountId: string, date: string, destinationAccountId?: string) =>
                        Movement.create({
                            id: randomUUID(),
                            accountId,
                            destinationAccountId,
                            type: destinationAccountId === undefined ? MovementType.EXPENSE : MovementType.TRANSFER,
                            amountInCents: 100,
                            category: destinationAccountId === undefined ? MovementCategory.GROCERIES : null,
                            description: "m",
                            date: new Date(date),
                        });
                    const late = make(card.id, "2026-05-10T00:00:00.000Z");
                    const earlyA = make(card.id, "2026-05-02T00:00:00.000Z");
                    const earlyB = make(source.id, "2026-05-02T00:00:00.000Z", card.id);
                    const before = make(card.id, "2026-04-30T23:59:59.999Z");
                    const upper = make(card.id, "2026-05-20T00:00:00.000Z");
                    const elsewhere = make(other.id, "2026-05-03T00:00:00.000Z");
                    for (const movement of [late, earlyA, earlyB, before, upper, elsewhere]) {
                        await movementRepository.save(movement);
                    }
                    const from = new Date("2026-05-01T00:00:00.000Z");
                    const to = upper.date;

                    const band = await movementRepository.findByAccountsInBand([card.id], from, to, 10);
                    assert.deepEqual(
                        band.map((movement) => movement.id),
                        [earlyA.id, earlyB.id, late.id],
                    );
                    assert.deepEqual(
                        (await movementRepository.findByAccountsInBand([card.id], from, to, 2)).map(
                            (movement) => movement.id,
                        ),
                        [earlyA.id, earlyB.id],
                    );
                    assert.deepEqual(await movementRepository.findByAccountsInBand([], from, to, 10), []);
                    assert.deepEqual(await movementRepository.findByAccountsInBand([NOT_A_UUID], from, to, 10), []);
                }));

            void test("searchIncomingTransfers lista solo transferencias recibidas, filtra por [from, to) y ordena estable", () =>
                withBackend(async ({ accountRepository, movementRepository }) => {
                    const source = newAccount();
                    const card = newAccount();
                    const other = newAccount();
                    for (const account of [source, card, other]) await accountRepository.save(account);
                    const transfer = (accountId: string, destinationId: string, amount: number, date: string) =>
                        Movement.create({
                            id: randomUUID(),
                            accountId,
                            destinationAccountId: destinationId,
                            type: MovementType.TRANSFER,
                            amountInCents: amount,
                            description: "t",
                            date: new Date(date),
                        });
                    const first = transfer(source.id, card.id, 300, "2026-05-01T00:00:00.000Z");
                    const second = transfer(source.id, card.id, 100, "2026-05-01T00:00:00.000Z");
                    const third = transfer(source.id, card.id, 200, "2026-06-01T00:00:00.000Z");
                    const outgoing = transfer(card.id, source.id, 50, "2026-05-02T00:00:00.000Z");
                    const elsewhere = transfer(source.id, other.id, 70, "2026-05-02T00:00:00.000Z");
                    const expense = Movement.create({
                        id: randomUUID(),
                        accountId: card.id,
                        type: MovementType.EXPENSE,
                        amountInCents: 10,
                        category: MovementCategory.GROCERIES,
                        description: "e",
                        date: new Date("2026-05-03T00:00:00.000Z"),
                    });
                    for (const movement of [first, second, third, outgoing, elsewhere, expense]) {
                        await movementRepository.save(movement);
                    }
                    const ids = async (
                        query: Partial<Parameters<typeof movementRepository.searchIncomingTransfers>[1]>,
                    ) =>
                        (
                            await movementRepository.searchIncomingTransfers(card.id, { page: 1, limit: 10, ...query })
                        ).items.map((movement) => movement.id);

                    assert.deepEqual(await ids({}), [third.id, second.id, first.id]);
                    assert.deepEqual(await ids({ order: "asc" }), [first.id, second.id, third.id]);
                    assert.deepEqual(await ids({ sortBy: "amountInCents", order: "asc" }), [
                        second.id,
                        third.id,
                        first.id,
                    ]);
                    assert.deepEqual(await ids({ from: first.date, to: third.date, order: "asc" }), [
                        first.id,
                        second.id,
                    ]);
                    const page = await movementRepository.searchIncomingTransfers(card.id, { page: 2, limit: 2 });
                    assert.deepEqual(
                        page.items.map((movement) => movement.id),
                        [first.id],
                    );
                    assert.equal(page.total, 3);
                    assert.deepEqual(
                        await movementRepository.searchIncomingTransfers(source.id, { page: 1, limit: 10 }),
                        {
                            items: [outgoing],
                            total: 1,
                        },
                    );
                    assert.deepEqual(
                        await movementRepository.searchIncomingTransfers(randomUUID(), { page: 1, limit: 5 }),
                        {
                            items: [],
                            total: 0,
                        },
                    );
                    assert.deepEqual(
                        await movementRepository.searchIncomingTransfers(NOT_A_UUID, { page: 1, limit: 5 }),
                        {
                            items: [],
                            total: 0,
                        },
                    );
                }));

            void test("search devuelve página vacía para cuentas inexistentes o ids no UUID", () =>
                withBackend(async ({ movementRepository }) => {
                    assert.deepEqual(await movementRepository.search(randomUUID(), { page: 1, limit: 5 }), {
                        items: [],
                        total: 0,
                    });
                    assert.deepEqual(await movementRepository.search(NOT_A_UUID, { page: 1, limit: 5 }), {
                        items: [],
                        total: 0,
                    });
                }));

            void test("delete elimina y es idempotente", () =>
                withBackend(async ({ accountRepository, movementRepository }) => {
                    const account = newAccount();
                    await accountRepository.save(account);
                    const movement = newMovement(account.id);
                    await movementRepository.save(movement);
                    await movementRepository.delete(movement.id);
                    await movementRepository.delete(movement.id);
                    await movementRepository.delete(NOT_A_UUID);
                    assert.equal(await movementRepository.findById(movement.id), null);
                }));
        });

        void describe("installment purchases", () => {
            void test("round-trip con contadores, deuda restante y fechas", () =>
                withBackend(async ({ accountRepository, installmentPurchaseRepository }) => {
                    const account = newAccount({ type: AccountType.CREDIT });
                    await accountRepository.save(account);
                    const purchase = newPurchase(account.id);
                    chargeNextOn(purchase);
                    purchase.advanceInstallments(2);
                    await installmentPurchaseRepository.save(purchase);

                    const found = await installmentPurchaseRepository.findById(purchase.id);
                    assert.ok(found);
                    assert.equal(found.accountId, account.id);
                    assert.equal(found.description, HOSTILE_TEXT);
                    assert.equal(found.totalAmount.amountInCents, 120_000);
                    assert.equal(found.totalInstallments, 12);
                    assert.equal(found.paidInstallments, 1);
                    assert.equal(found.advancedInstallments, 2);
                    assert.equal(found.remainingInstallments, 9);
                    assert.equal(found.monthlyPayment.amountInCents, 10_000);
                    assert.equal(found.isActive, true);
                    assert.equal(found.startDate.getTime(), purchase.startDate.getTime());
                    assert.equal(found.createdAt.getTime(), purchase.createdAt.getTime());
                }));

            void test("upsert al cancelar conserva la posición y aísla la copia devuelta", () =>
                withBackend(async ({ accountRepository, installmentPurchaseRepository }) => {
                    const account = newAccount({ type: AccountType.CREDIT });
                    await accountRepository.save(account);
                    const first = newPurchase(account.id);
                    const second = newPurchase(account.id);
                    await installmentPurchaseRepository.save(first);
                    await installmentPurchaseRepository.save(second);

                    const copy = await installmentPurchaseRepository.findById(first.id);
                    assert.ok(copy);
                    copy.cancel();
                    assert.equal((await installmentPurchaseRepository.findById(first.id))?.isActive, true);

                    await installmentPurchaseRepository.save(copy);
                    const listed = await installmentPurchaseRepository.findByAccount(account.id);
                    assert.deepEqual(
                        listed.map((purchase) => purchase.id),
                        [first.id, second.id],
                    );
                    assert.equal(listed[0]?.isActive, false);
                }));

            void test("listas vacías, desconocidos y no UUID", () =>
                withBackend(async ({ installmentPurchaseRepository }) => {
                    assert.deepEqual(await installmentPurchaseRepository.findByAccount(randomUUID()), []);
                    assert.deepEqual(await installmentPurchaseRepository.findByAccount(NOT_A_UUID), []);
                    assert.equal(await installmentPurchaseRepository.findById(randomUUID()), null);
                    assert.equal(await installmentPurchaseRepository.findById(NOT_A_UUID), null);
                }));
        });

        void describe("locking ports", () => {
            // FOR UPDATE solo existe dentro de una transacción.
            void test("findForUpdate devuelve las cuentas existentes en orden ascendente de id sin repetir", () =>
                withBackend(({ accountRepository, unitOfWork }) =>
                    unitOfWork.run(async () => {
                        const accounts = [newAccount(), newAccount(), newAccount()];
                        for (const account of accounts) await accountRepository.save(account);
                        const ascending = accounts.map((account) => account.id).sort();
                        const found = await accountRepository.findForUpdate([
                            ascending[2].toUpperCase(),
                            ascending[0],
                            ascending[2],
                            randomUUID(),
                            NOT_A_UUID,
                            ascending[1],
                        ]);
                        assert.deepEqual(
                            found.map((account) => account.id),
                            ascending,
                        );
                        assert.deepEqual(await accountRepository.findForUpdate([]), []);
                        assert.deepEqual(await accountRepository.findForUpdate([randomUUID(), NOT_A_UUID]), []);
                    }),
                ));

            void test("findForUpdate entrega copias: mutarlas sin save no altera lo almacenado", () =>
                withBackend(({ accountRepository, unitOfWork }) =>
                    unitOfWork.run(async () => {
                        const account = newAccount();
                        await accountRepository.save(account);
                        const [copy] = await accountRepository.findForUpdate([account.id]);
                        copy.applyMovement(MovementType.INCOME, Money.fromCents(999));
                        assert.equal((await accountRepository.findById(account.id))?.currentBalance.amountInCents, 0);
                    }),
                ));

            void test("findByIdForUpdate devuelve la compra con sus contadores y null si no existe o no es UUID", () =>
                withBackend(({ accountRepository, installmentPurchaseRepository, unitOfWork }) =>
                    unitOfWork.run(async () => {
                        const account = newAccount({ type: AccountType.CREDIT });
                        await accountRepository.save(account);
                        const purchase = newPurchase(account.id);
                        chargeNextOn(purchase);
                        await installmentPurchaseRepository.save(purchase);
                        const found = await installmentPurchaseRepository.findByIdForUpdate(purchase.id);
                        assert.ok(found);
                        assert.equal(found.id, purchase.id);
                        assert.equal(found.paidInstallments, 1);
                        assert.equal(await installmentPurchaseRepository.findByIdForUpdate(randomUUID()), null);
                        assert.equal(await installmentPurchaseRepository.findByIdForUpdate(NOT_A_UUID), null);
                    }),
                ));

            void test("lockForUpdate no falla con un hogar existente, inexistente o con id no UUID", () =>
                withBackend(({ groupRepository, unitOfWork }) =>
                    unitOfWork.run(async () => {
                        await groupRepository.lockForUpdate(DEMO_GROUP_ID);
                        await groupRepository.lockForUpdate(randomUUID());
                        await groupRepository.lockForUpdate(NOT_A_UUID);
                    }),
                ));

            void test("insert crea la pertenencia y una repetida lanza UniqueConstraintViolationError sin cambiarla", () =>
                withBackend(async ({ userRepository, groupMembershipRepository }) => {
                    const user = User.create({
                        id: randomUUID(),
                        email: "nuevo@example.test",
                        passwordHash: "x",
                        name: "Nuevo",
                    });
                    await userRepository.save(user);
                    await groupMembershipRepository.insert(
                        new GroupMembership({ groupId: DEMO_GROUP_ID, userId: user.id, role: GroupRole.READER }),
                    );
                    await assert.rejects(
                        groupMembershipRepository.insert(
                            new GroupMembership({
                                groupId: DEMO_GROUP_ID,
                                userId: user.id,
                                role: GroupRole.GROUP_ADMIN,
                            }),
                        ),
                        UniqueConstraintViolationError,
                    );
                    assert.equal(
                        (await groupMembershipRepository.find(DEMO_GROUP_ID, user.id))?.role,
                        GroupRole.READER,
                    );
                }));
        });

        void describe("unit of work", () => {
            void test("al resolver persiste todas las escrituras y devuelve el resultado", () =>
                withBackend(async ({ accountRepository, movementRepository, unitOfWork }) => {
                    const account = newAccount();
                    const movement = newMovement(account.id);
                    const result = await unitOfWork.run(async () => {
                        await accountRepository.save(account);
                        await movementRepository.save(movement);
                        return "done";
                    });
                    assert.equal(result, "done");
                    assert.ok(await accountRepository.findById(account.id));
                    assert.ok(await movementRepository.findById(movement.id));
                }));

            void test("si la operación falla se revierten todas las escrituras y se relanza la misma instancia", () =>
                withBackend(
                    async ({ accountRepository, movementRepository, installmentPurchaseRepository, unitOfWork }) => {
                        const kept = newAccount({ name: "Previa" });
                        await accountRepository.save(kept);
                        const account = newAccount();
                        const movement = newMovement(kept.id);
                        const purchase = newPurchase(kept.id);
                        const failure = new Error("boom");

                        await assert.rejects(
                            unitOfWork.run(async () => {
                                await accountRepository.save(account);
                                await movementRepository.save(movement);
                                await installmentPurchaseRepository.save(purchase);
                                throw failure;
                            }),
                            (thrown) => thrown === failure,
                        );

                        assert.equal(await accountRepository.findById(account.id), null);
                        assert.equal(await movementRepository.findById(movement.id), null);
                        assert.equal(await installmentPurchaseRepository.findById(purchase.id), null);
                        assert.ok(await accountRepository.findById(kept.id));
                    },
                ));

            void test("una operación fallida no impide la siguiente", () =>
                withBackend(async ({ accountRepository, unitOfWork }) => {
                    await assert.rejects(
                        unitOfWork.run(async () => {
                            await accountRepository.save(newAccount());
                            throw new Error("first");
                        }),
                    );
                    const account = newAccount();
                    await unitOfWork.run(() => accountRepository.save(account));
                    assert.deepEqual(
                        (await accountRepository.findByUser(DEMO_USER_ID)).map((stored) => stored.id),
                        [account.id],
                    );
                }));

            void test("run anidado se une a la transacción externa y se revierte con ella", () =>
                withBackend(async ({ accountRepository, unitOfWork }) => {
                    const outer = newAccount({ name: "Externa" });
                    const inner = newAccount({ name: "Interna" });
                    await assert.rejects(
                        unitOfWork.run(async () => {
                            await accountRepository.save(outer);
                            await unitOfWork.run(() => accountRepository.save(inner));
                            throw new Error("outer failure");
                        }),
                    );
                    assert.equal(await accountRepository.findById(outer.id), null);
                    assert.equal(await accountRepository.findById(inner.id), null);

                    await unitOfWork.run(async () => {
                        await accountRepository.save(outer);
                        await unitOfWork.run(() => accountRepository.save(inner));
                    });
                    assert.ok(await accountRepository.findById(outer.id));
                    assert.ok(await accountRepository.findById(inner.id));
                }));

            void test("dentro de run las lecturas ven las escrituras de la misma operación", () =>
                withBackend(async ({ accountRepository, unitOfWork }) => {
                    const account = newAccount();
                    await unitOfWork.run(async () => {
                        await accountRepository.save(account);
                        assert.ok(await accountRepository.findById(account.id));
                    });
                }));
        });
    });
}
