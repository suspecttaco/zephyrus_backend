import { randomUUID } from "node:crypto";
import { AccountErasure } from "../../src/application/account-erasure.js";
import { noopAccountEmailDispatcher } from "../../src/application/account-email.js";
import type { AccountEmailDispatcher } from "../../src/application/account-email.js";
import { SessionRevoker } from "../../src/application/session-revoker.js";
import type { UnitOfWork } from "../../src/application/unit-of-work.js";
import type { ContractRepositories } from "../contracts/repository-contract.js";

export function erasureFor(
    repos: ContractRepositories,
    overrides: { dispatcher?: AccountEmailDispatcher; unitOfWork?: UnitOfWork } = {},
): AccountErasure {
    const now = () => new Date();
    return new AccountErasure({
        repositories: {
            users: repos.userRepository,
            groups: repos.groupRepository,
            memberships: repos.groupMembershipRepository,
            expenses: repos.expenseRepository,
            participations: repos.expenseParticipationRepository,
            settlements: repos.settlementRepository,
            loans: repos.loanRepository,
            debts: repos.householdDebtRepository,
            householdDebts: repos.householdDebtRepository,
            accounts: repos.accountRepository,
            movements: repos.movementRepository,
            purchases: repos.installmentPurchaseRepository,
            recurringPayments: repos.recurringPaymentRepository,
            contacts: repos.contactRepository,
            personalDebts: repos.personalDebtRepository,
            debtCollections: repos.debtCollectionRepository,
            notifications: repos.notificationRepository,
            feedback: repos.feedbackRepository,
            releaseNotes: repos.releaseNoteRepository,
            supportRequests: repos.supportRequestRepository,
            preferences: repos.userPreferencesRepository,
            sessions: repos.refreshSessionRepository,
            accountTokens: repos.accountTokenRepository,
            expenseRequests: repos.expenseRequestRepository,
            categories: repos.ownCategoryRepository,
            events: repos.eventRepository,
            auditLogs: repos.auditLogRepository,
        },
        unitOfWork: overrides.unitOfWork ?? repos.unitOfWork,
        revoker: new SessionRevoker(repos.refreshSessionRepository, { revoke: () => Promise.resolve() }, 0, now),
        passwords: { hash: () => Promise.resolve(`hash-${randomUUID()}`) },
        subjects: { of: (value) => value },
        dispatcher: overrides.dispatcher ?? noopAccountEmailDispatcher,
        audit: { record: () => Promise.resolve() },
        now,
    });
}
