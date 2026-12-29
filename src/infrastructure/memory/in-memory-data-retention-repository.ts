import type { AccountToken } from "../../domain/entities/account-token.js";
import type { HouseholdInvitation } from "../../domain/entities/household-invitation.js";
import type { RefreshSession } from "../../domain/entities/refresh-session.js";
import type {
    IDataRetentionRepository,
    StorageSize,
    StoredRetentionCategory,
} from "../../domain/repositories/data-retention-repository.js";
import type { ExpenseRequest } from "../../domain/repositories/expense-request-repository.js";
import type { RetentionSource } from "./retention-source.js";

export interface MemoryRetentionSources {
    sessions: RetentionSource<RefreshSession>;
    accountTokens: RetentionSource<AccountToken>;
    expenseRequests: RetentionSource<ExpenseRequest>;
    householdInvitations: RetentionSource<HouseholdInvitation>;
}

interface Rule {
    expired(before: Date): number;
    remove(before: Date, limit: number): number;
}

function rule<T>(source: RetentionSource<T>, matches: (row: T, before: Date) => boolean): Rule {
    const expired = (before: Date): T[] => source.rows().filter((row) => matches(row, before));
    return {
        expired: (before) => expired(before).length,
        remove: (before, limit) => {
            const batch = expired(before).slice(0, limit);
            source.remove(batch);
            return batch.length;
        },
    };
}

export class InMemoryDataRetentionRepository implements IDataRetentionRepository {
    private readonly rules: Record<StoredRetentionCategory, Rule>;

    constructor(sources: MemoryRetentionSources) {
        this.rules = {
            sessions: rule(sources.sessions, (row, before) => row.expiresAt < before),
            account_tokens: rule(sources.accountTokens, (row, before) => row.expiresAt < before),
            expense_requests: rule(sources.expenseRequests, (row, before) => row.createdAt < before),
            household_invitations: rule(sources.householdInvitations, (row, before) => row.expiresAt < before),
        };
    }

    count(category: StoredRetentionCategory, before: Date): Promise<number> {
        return Promise.resolve(this.rules[category].expired(before));
    }

    delete(category: StoredRetentionCategory, before: Date, limit: number): Promise<number> {
        return Promise.resolve(this.rules[category].remove(before, limit));
    }

    size(): Promise<StorageSize | null> {
        return Promise.resolve(null);
    }
}
