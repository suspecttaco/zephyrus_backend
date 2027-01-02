import type { Account } from "../../../domain/entities/account.js";
import type { PersonalDebt } from "../../../domain/entities/personal-debt.js";
import { AccountType } from "../../../domain/enums.js";
import {
    CollectionAccountRequiredError,
    FieldValidationError,
    NotFoundError,
    UnprocessableEntityError,
} from "../../../domain/errors.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";
import { fingerprintOf } from "../../fingerprint.js";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";

export { fingerprintOf };

export const MAX_OPEN_DEBTS = DEFAULT_RESOURCE_LIMITS.personal_debts;
export const MAX_COLLECTIONS_PER_DEBT = DEFAULT_RESOURCE_LIMITS.personal_debt_collections;

// La transacción retiene el candado global de eventos: el tope acota cuánto bloquea al resto de escrituras.
export const MAX_DEBTS_PER_BULK_COLLECTION = 100;

const DESCRIPTION_MAX = 200;

export function describeDebtMovement(prefix: string, concept: string, contactName: string): string {
    return `${prefix}: ${concept} (${contactName})`.slice(0, DESCRIPTION_MAX);
}

export function isCollectionAccount(account: Account): boolean {
    return account.type === AccountType.DEBIT || account.type === AccountType.CASH;
}

export async function assertOpenCapacity(
    debts: IPersonalDebtRepository,
    creditorUserId: string,
    limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
): Promise<void> {
    assertWithinLimit("personal_debts", await debts.countOpenByCreditor(creditorUserId), limits);
}

export async function assertHasCollectionAccount(accounts: IAccountRepository, userId: string): Promise<void> {
    const own = await accounts.findByUser(userId);
    if (!own.some(isCollectionAccount)) {
        throw new CollectionAccountRequiredError("a cash or debit account is required to collect debts");
    }
}

function chosenCollectionAccount(own: readonly Account[], accountId: string): Account {
    const chosen = own.find((account) => account.id === accountId);
    if (!chosen) throw new NotFoundError("account not found");
    if (!isCollectionAccount(chosen)) {
        if (!own.some(isCollectionAccount)) {
            throw new CollectionAccountRequiredError("a cash or debit account is required to collect debts");
        }
        throw new UnprocessableEntityError("collections can only enter a cash or debit account");
    }
    return chosen;
}

export async function requireCollectionAccount(
    accounts: IAccountRepository,
    userId: string,
    accountId: string,
): Promise<Account> {
    return chosenCollectionAccount(await accounts.findByUser(userId), accountId);
}

// Lee sin bloqueo para decidir; el llamador bloquea después solo la cuenta elegida.
export async function resolveCollectionAccount(
    accounts: IAccountRepository,
    creditorUserId: string,
    debt: PersonalDebt,
    accountId?: string,
): Promise<Account> {
    const own = await accounts.findByUser(creditorUserId);
    if (accountId !== undefined) return chosenCollectionAccount(own, accountId);
    const eligible = own.filter(isCollectionAccount);
    if (eligible.length === 0) {
        throw new CollectionAccountRequiredError("a cash or debit account is required to collect debts");
    }
    const ofDebt = eligible.find((account) => account.id === debt.creditorAccountId);
    if (ofDebt) return ofDebt;
    if (eligible.length === 1) return eligible[0];
    throw new FieldValidationError("accountId", "accountId is required when there are several cash or debit accounts");
}
