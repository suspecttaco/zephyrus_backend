import { breakdownByCounterparty } from "../../../domain/my-share.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { safeSum } from "../../safe-sum.js";
import type { DebtSummary } from "../personal-debts/queries.js";
import { compareText } from "./dashboard-cards.js";
import type { LoadedHousehold } from "./dashboard-households.js";
import { DASHBOARD_CONCEPTS } from "./dashboard-types.js";
import type { DashboardConceptTotals, DashboardPerson } from "./dashboard-types.js";

// Solo `User.name` y solo de quien sigue siendo miembro de un hogar donde aún hay saldo con esa persona: nunca el correo.
export async function resolveUserNames(
    users: Pick<IUserRepository, "findById">,
    households: readonly LoadedHousehold[],
): Promise<Map<string, string>> {
    const eligible = new Set<string>();
    for (const household of households) {
        for (const counterparty of household.totals.counterparties) {
            if (household.memberIds.has(counterparty.userId)) eligible.add(counterparty.userId);
        }
    }
    const found = await Promise.all([...eligible].map(async (id) => [id, (await users.findById(id))?.name] as const));
    const names = new Map<string, string>();
    for (const [id, name] of found) if (name !== undefined) names.set(id, name);
    return names;
}

function emptyConcepts(): DashboardConceptTotals[] {
    return DASHBOARD_CONCEPTS.map((concept) => ({
        concept,
        owedToMeInCents: 0,
        iOweInCents: 0,
        netInCents: 0,
        lineCount: 0,
    }));
}

function addConcepts(
    into: DashboardConceptTotals[],
    from: readonly {
        concept: string;
        owedToMeInCents: number;
        iOweInCents: number;
        netInCents: number;
        lineCount: number;
    }[],
): void {
    for (const row of from) {
        const target = into.find((entry) => entry.concept === row.concept);
        if (target === undefined) continue;
        target.owedToMeInCents = safeSum([target.owedToMeInCents, row.owedToMeInCents]);
        target.iOweInCents = safeSum([target.iOweInCents, row.iOweInCents]);
        target.netInCents = target.owedToMeInCents - target.iOweInCents;
        target.lineCount += row.lineCount;
    }
}

// Sin compensar entre hogares: el neto de cada par en cada hogar suma por separado a lo que debe o a lo que le deben.
export function buildUserPersons(
    households: readonly LoadedHousehold[],
    names: ReadonlyMap<string, string>,
): DashboardPerson[] {
    const people = new Map<string, DashboardPerson>();
    for (const household of households) {
        for (const [userId, pair] of breakdownByCounterparty(household.lines)) {
            const person = people.get(userId) ?? {
                kind: "USER" as const,
                id: userId,
                name: names.get(userId) ?? null,
                owedToMeInCents: 0,
                iOweInCents: 0,
                netInCents: 0,
                dueNowInCents: null,
                byConcept: emptyConcepts(),
            };
            person.owedToMeInCents = safeSum([person.owedToMeInCents, Math.max(0, pair.netInCents)]);
            person.iOweInCents = safeSum([person.iOweInCents, Math.max(0, -pair.netInCents)]);
            person.netInCents = person.owedToMeInCents - person.iOweInCents;
            addConcepts(person.byConcept, pair.byConcept);
            people.set(userId, person);
        }
    }
    return [...people.values()];
}

export function buildContactPersons(summary: DebtSummary): DashboardPerson[] {
    return summary.byContact.map((contact) => ({
        kind: "CONTACT" as const,
        id: contact.contactId,
        name: contact.contactName,
        owedToMeInCents: contact.remainingInCents,
        iOweInCents: 0,
        netInCents: contact.remainingInCents,
        dueNowInCents: contact.dueNowInCents,
        byConcept: emptyConcepts().map((row) =>
            row.concept === "PERSONAL_DEBT"
                ? {
                      ...row,
                      owedToMeInCents: contact.remainingInCents,
                      netInCents: contact.remainingInCents,
                      lineCount: contact.count,
                  }
                : row,
        ),
    }));
}

export function personsOnSide(
    persons: readonly DashboardPerson[],
    side: "iOweInCents" | "owedToMeInCents",
): DashboardPerson[] {
    return persons
        .filter((person) => person[side] > 0)
        .sort((a, b) => {
            if (b[side] !== a[side]) return b[side] - a[side];
            if (a.name !== b.name) {
                if (a.name === null) return 1;
                if (b.name === null) return -1;
                return compareText(a.name, b.name);
            }
            return compareText(a.id, b.id);
        });
}
