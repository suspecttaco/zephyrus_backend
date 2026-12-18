import { civilToIso, addDays } from "../../../domain/civil-date.js";
import { AccountType } from "../../../domain/enums.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { indexActiveDebts } from "../../../domain/own-vs-owed.js";
import { todayIn } from "../../business-date.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { safeSum } from "../../safe-sum.js";
import type { ListAllMovements } from "../list-all-movements.js";
import type { ListCardCutoffs } from "../list-card-cutoffs.js";
import { pendingPaymentsOf } from "../my-share/my-share-loader.js";
import type { MyShareDependencies } from "../my-share/my-share-loader.js";
import type { GetDebtSummary } from "../personal-debts/queries.js";
import type { ListRecurringPaymentOccurrences } from "../recurring-payments/list-recurring-payment-occurrences.js";
import { buildDashboardAccounts } from "./dashboard-accounts.js";
import { buildDashboardCards, cardsDueThisMonth } from "./dashboard-cards.js";
import { byHouseholdOrder, householdView, loadDashboardHouseholds } from "./dashboard-households.js";
import { loadDashboardMovements } from "./dashboard-movements.js";
import { buildContactPersons, buildUserPersons, personsOnSide, resolveUserNames } from "./dashboard-persons.js";
import { OVERDUE_LOOKBACK_DAYS } from "./dashboard-types.js";
import type { DashboardSummary } from "./dashboard-types.js";
import { buildUpcoming } from "./dashboard-upcoming.js";
import type { HouseholdDebts } from "./dashboard-upcoming.js";

export interface DashboardDependencies {
    accounts: Pick<IAccountRepository, "findByUser">;
    installments: Pick<IInstallmentPurchaseRepository, "findActiveByAccounts">;
    debts: Pick<IPersonalDebtRepository, "findActiveByCreditor">;
    users: Pick<IUserRepository, "findById">;
    myShare: MyShareDependencies;
    cardCutoffs: Pick<ListCardCutoffs, "execute">;
    debtSummary: Pick<GetDebtSummary, "execute">;
    allMovements: Pick<ListAllMovements, "execute">;
    occurrences: Pick<ListRecurringPaymentOccurrences, "execute">;
}

// Solo lee y compone: sin escrituras, bloqueos, eventos ni caché. Las lecturas no forman una instantánea.
export class GetDashboardSummary {
    constructor(
        private readonly deps: DashboardDependencies,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        recentLimit: number;
        upcomingDays: number;
    }): Promise<DashboardSummary> {
        const generatedAt = this.now();
        const zone = await this.zones.forUser(input.context.ownerUserId);
        const today = todayIn(generatedAt, zone);
        const month = civilToIso(today).slice(0, 7);
        const userId = input.context.ownerUserId.toLowerCase();
        const accounts = await this.deps.accounts.findByUser(userId);
        const creditIds = accounts
            .filter((account) => account.type === AccountType.CREDIT)
            .map((account) => account.id);
        const [purchases, cutoffs, loaded, debtSummary, movements, occurrences, activeDebts] = await Promise.all([
            this.deps.installments.findActiveByAccounts(creditIds),
            this.deps.cardCutoffs.execute({ context: input.context }),
            loadDashboardHouseholds(this.deps.myShare, userId),
            this.deps.debtSummary.execute({ context: input.context }),
            loadDashboardMovements(this.deps.allMovements, {
                context: input.context,
                recentLimit: input.recentLimit,
                today,
                now: generatedAt,
                zone,
            }),
            this.deps.occurrences.execute({
                context: input.context,
                from: addDays(today, -OVERDUE_LOOKBACK_DAYS),
                to: addDays(today, input.upcomingDays + 1),
                page: 1,
                limit: Number.MAX_SAFE_INTEGER,
            }),
            this.deps.debts.findActiveByCreditor(userId),
        ]);

        const debtIndex = indexActiveDebts(activeDebts);
        const cards = buildDashboardCards({ accounts, purchases, cutoffs, today, month, debts: debtIndex });
        const installmentDebtInCents = safeSum(cards.map((card) => card.installmentDebtInCents));
        const names = await resolveUserNames(this.deps.users, loaded.households);
        const nameOf = (id: string): string | null => names.get(id) ?? null;
        const households = loaded.households.map((household) => householdView(household, nameOf));
        const people = [...buildUserPersons(loaded.households, names), ...buildContactPersons(debtSummary)];

        const owingHouseholds = households.filter((h) => h.iOweInCents > 0).sort(byHouseholdOrder("iOweInCents"));
        const owedHouseholds = households
            .filter((h) => h.owedToMeInCents > 0)
            .sort(byHouseholdOrder("owedToMeInCents"));
        const debts: HouseholdDebts[] = [];
        for (const household of loaded.households) {
            if (household.totals.iOweInCents <= 0) continue;
            debts.push({
                groupId: household.groupId,
                name: household.name,
                payments: await pendingPaymentsOf(this.deps.myShare, household.groupId, userId, household.rows),
            });
        }

        const householdsOweInCents = safeSum(owingHouseholds.map((h) => h.iOweInCents));
        const cardsInCents = cardsDueThisMonth(cards);
        const householdsOwedInCents = safeSum(owedHouseholds.map((h) => h.owedToMeInCents));
        const personalDebtsInCents = safeSum([debtSummary.totalRemainingInCents]);
        const owedTotal = safeSum([householdsOwedInCents, personalDebtsInCents]);
        const owesTotal = safeSum([cardsInCents, householdsOweInCents]);
        return {
            generatedAt,
            today: civilToIso(today),
            month,
            accounts: buildDashboardAccounts(
                accounts,
                installmentDebtInCents,
                debtIndex,
                new Map(cards.map((card) => [card.accountId, card.ownShareInCents])),
            ),
            owes: {
                month: {
                    month,
                    cardsInCents,
                    householdsInCents: householdsOweInCents,
                    totalInCents: owesTotal,
                },
                cards,
                households: owingHouseholds,
                householdsTruncated: loaded.truncated,
                persons: personsOnSide(people, "iOweInCents"),
            },
            owed: {
                totalInCents: owedTotal,
                householdsInCents: householdsOwedInCents,
                personalDebtsInCents,
                households: owedHouseholds,
                householdsTruncated: loaded.truncated,
                persons: personsOnSide(people, "owedToMeInCents"),
            },
            netInCents: owedTotal - owesTotal,
            upcoming: buildUpcoming({
                today,
                days: input.upcomingDays,
                cards,
                accounts,
                purchases,
                occurrences: occurrences.items,
                debts,
            }),
            recentMovements: movements.recent,
            monthMovements: movements.monthTotals,
            reconciled: loaded.reconciled,
        };
    }
}
