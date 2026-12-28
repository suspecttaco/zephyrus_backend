import assert from "node:assert/strict";
import { GetGroupLedger } from "../../src/application/use-cases/get-group-ledger.js";
import { GetGroupBalance } from "../../src/application/use-cases/groups/get-group-balance.js";
import { GetGroupDebts } from "../../src/application/use-cases/groups/get-group-debts.js";
import { GetGroupNetBalances } from "../../src/application/use-cases/groups/get-group-net-balances.js";
import { UserRole } from "../../src/domain/enums.js";
import {
    serializeBalance,
    serializeLedgerEntry,
    serializeNetBalance,
    serializeSimplifiedPayment,
} from "../../src/presentation/serializers.js";
import type { Actor, EntitiesApp } from "./entities-support.js";

export const VIEWS = ["balance", "balances", "deudas", "libreta"] as const;
export type ViewName = (typeof VIEWS)[number];

export const viewPath = (groupId: string, view: ViewName): string =>
    `/api/v1/grupos/${groupId}/${view}${view === "libreta" ? "?limit=100" : ""}`;

// Calculo directo sobre los repositorios sin cache: el oraculo de frescura.
export async function directViews(app: EntitiesApp, groupId: string): Promise<Record<ViewName, unknown>> {
    const { repos } = app;
    const [membership] = await repos.groupMembershipRepository.findByGroup(groupId);
    const context = { ownerUserId: membership.userId, role: UserRole.MEMBER };
    const input = { context, groupId };
    const sources = [repos.groupRepository, repos.groupMembershipRepository, repos.crossBalanceRepository] as const;
    const ledger = await new GetGroupLedger(
        repos.expenseRepository,
        repos.expenseParticipationRepository,
        repos.loanRepository,
    ).execute(groupId);
    return {
        balance: (await new GetGroupBalance(...sources).execute(input)).map(serializeBalance),
        balances: (await new GetGroupNetBalances(...sources).execute(input)).map(serializeNetBalance),
        deudas: (await new GetGroupDebts(...sources).execute(input)).map(serializeSimplifiedPayment),
        libreta: ledger.map(serializeLedgerEntry),
    };
}

export async function httpViews(app: EntitiesApp, groupId: string, who: Actor): Promise<Record<ViewName, unknown>> {
    const out: Partial<Record<ViewName, unknown>> = {};
    for (const view of VIEWS) {
        const reply = await app.call("GET", viewPath(groupId, view), who);
        assert.equal(reply.status, 200, view);
        out[view] = reply.body.data;
    }
    return out as Record<ViewName, unknown>;
}
