import { LoanStatus, UserRole } from "../../../domain/enums.js";
import { UnauthenticatedError } from "../../../domain/errors.js";
import type { AccountDeletionBlockReason } from "../../../domain/errors.js";
import type { ICrossBalanceRepository } from "../../../domain/repositories/cross-balance-repository.js";
import type { IHouseholdDebtRepository } from "../../../domain/repositories/household-debt-repository.js";
import type { ILoanRepository } from "../../../domain/repositories/loan-repository.js";
import type { ISettlementRepository } from "../../../domain/repositories/settlement-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { PENDING_SETTLEMENT_STATUSES } from "../../../domain/settlement-status-groups.js";
import { blockReasons, groupStandings } from "../../account-erasure.js";
import type { GroupBlockerSources, GroupStanding } from "../../account-erasure.js";
import type { ChangeCodeGuard } from "../../change-code-guard.js";
import { netsFromCrossBalances } from "../../net-balances.js";

export interface AccountDeletionPreview {
    codeRequired: boolean;
    blockers: { reason: AccountDeletionBlockReason; groups: { id: string; name: string }[] }[];
    pending: {
        groupId: string;
        name: string;
        netInCents: number;
        openSettlements: number;
        openLoans: number;
        openDebts: number;
    }[];
}

export interface AccountDeletionPreviewDependencies extends Omit<GroupBlockerSources, "users"> {
    users: Pick<IUserRepository, "findById" | "findByIds" | "lockIdsByRole">;
    codes: ChangeCodeGuard;
    crossBalances: Pick<ICrossBalanceRepository, "findByGroup">;
    settlements: Pick<ISettlementRepository, "search">;
    loans: Pick<ILoanRepository, "search">;
    householdDebts: Pick<IHouseholdDebtRepository, "findOpenInvolving">;
}

export class GetAccountDeletionPreview {
    constructor(private readonly deps: AccountDeletionPreviewDependencies) {}

    async execute(input: { userId: string }): Promise<AccountDeletionPreview> {
        const { users, codes } = this.deps;
        const user = await users.findById(input.userId);
        if (!user) throw new UnauthenticatedError("unauthenticated");
        // Sin unidad de trabajo el bloqueo dura una sentencia: aquí solo se cuenta.
        const adminIds = await users.lockIdsByRole(UserRole.HOUSEHOLD_ADMIN);
        const standings = await groupStandings(this.deps, user.id);
        const names = new Map(standings.map(({ group }) => [group.id, group.name]));
        const blockers = blockReasons(user, adminIds, standings).map(([reason, groupIds]) => ({
            reason,
            groups: groupIds.map((id) => ({ id, name: names.get(id) ?? "" })),
        }));
        const pending = [];
        for (const standing of standings) {
            const entry = await this.pendingIn(standing, user.id);
            if (entry.netInCents || entry.openSettlements || entry.openLoans || entry.openDebts) pending.push(entry);
        }
        return { codeRequired: codes.required, blockers, pending };
    }

    private async pendingIn({ group }: GroupStanding, userId: string) {
        const { crossBalances, settlements, loans, householdDebts } = this.deps;
        const one = { groupId: group.id, page: 1, limit: 1, statuses: PENDING_SETTLEMENT_STATUSES };
        const [rows, owing, owed, active, debts] = await Promise.all([
            crossBalances.findByGroup(group.id),
            settlements.search({ ...one, fromUserId: userId }),
            settlements.search({ ...one, toUserId: userId }),
            loans.search({ groupId: group.id, partyUserId: userId, status: LoanStatus.ACTIVE, page: 1, limit: 1 }),
            householdDebts.findOpenInvolving(group.id, userId),
        ]);
        const own = netsFromCrossBalances(rows, [userId]).find((entry) => entry.userId === userId);
        return {
            groupId: group.id,
            name: group.name,
            netInCents: own?.net ?? 0,
            openSettlements: owing.total + owed.total,
            openLoans: active.total,
            openDebts: debts.length,
        };
    }
}
