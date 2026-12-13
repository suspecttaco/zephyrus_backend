import { breakdownByConcept, summarizeMyShare } from "../../../domain/my-share.js";
import type { ConceptTotals, MyShareLine, MyShareTotals } from "../../../domain/my-share.js";
import type { CrossBalance } from "../../../domain/entities/cross-balance.js";
import { loadMyShare } from "../my-share/my-share-loader.js";
import type { MyShareDependencies } from "../my-share/my-share-loader.js";
import { compareText } from "./dashboard-cards.js";
import { MAX_DASHBOARD_HOUSEHOLDS } from "./dashboard-types.js";
import type { DashboardConceptTotals, DashboardHousehold } from "./dashboard-types.js";

export interface LoadedHousehold {
    groupId: string;
    name: string;
    lines: MyShareLine[];
    rows: CrossBalance[];
    totals: MyShareTotals;
    memberIds: ReadonlySet<string>;
}

export interface LoadedHouseholds {
    households: LoadedHousehold[];
    truncated: boolean;
    reconciled: boolean;
}

export function withPersonalDebt(
    concepts: readonly ConceptTotals[],
    personal?: DashboardConceptTotals,
): DashboardConceptTotals[] {
    return [
        ...concepts,
        personal ?? { concept: "PERSONAL_DEBT", owedToMeInCents: 0, iOweInCents: 0, netInCents: 0, lineCount: 0 },
    ];
}

// Una lectura de loadMyShare por hogar, en secuencia: cada una ya paraleliza sus fuentes y el pool de conexiones es finito.
export async function loadDashboardHouseholds(deps: MyShareDependencies, userId: string): Promise<LoadedHouseholds> {
    const [groups, memberships] = await Promise.all([
        deps.groups.findByUser(userId),
        deps.memberships.findByUser(userId),
    ]);
    const joinedAt = new Map(memberships.map((membership) => [membership.groupId, membership.joinedAt.getTime()]));
    const ordered = groups
        .filter((group) => joinedAt.has(group.id))
        .sort((a, b) => (joinedAt.get(a.id) ?? 0) - (joinedAt.get(b.id) ?? 0) || compareText(a.id, b.id));
    const households: LoadedHousehold[] = [];
    let reconciled = true;
    for (const group of ordered.slice(0, MAX_DASHBOARD_HOUSEHOLDS)) {
        const loaded = await loadMyShare(deps, group.id, userId);
        const members = await deps.memberships.findByGroup(group.id);
        reconciled = reconciled && loaded.reconciled;
        households.push({
            groupId: group.id,
            name: group.name,
            lines: loaded.lines,
            rows: loaded.rows,
            totals: summarizeMyShare(loaded.lines),
            memberIds: new Set(members.map((member) => member.userId)),
        });
    }
    return { households, truncated: ordered.length > MAX_DASHBOARD_HOUSEHOLDS, reconciled };
}

export function householdView(
    household: LoadedHousehold,
    nameOf: (userId: string) => string | null,
): DashboardHousehold {
    return {
        groupId: household.groupId,
        name: household.name,
        owedToMeInCents: household.totals.owedToMeInCents,
        iOweInCents: household.totals.iOweInCents,
        netInCents: household.totals.netInCents,
        members: household.totals.counterparties.map((counterparty) => ({
            userId: counterparty.userId,
            name: nameOf(counterparty.userId),
            netInCents: counterparty.netInCents,
        })),
        byConcept: withPersonalDebt(breakdownByConcept(household.lines)),
    };
}

export function byHouseholdOrder(side: "iOweInCents" | "owedToMeInCents") {
    return (a: DashboardHousehold, b: DashboardHousehold): number =>
        b[side] - a[side] || compareText(a.name, b.name) || compareText(a.groupId, b.groupId);
}
