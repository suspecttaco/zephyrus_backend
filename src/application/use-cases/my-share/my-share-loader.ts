import type { CrossBalance } from "../../../domain/entities/cross-balance.js";
import type { ExpenseParticipation } from "../../../domain/entities/expense-participation.js";
import { ForbiddenError } from "../../../domain/errors.js";
import { netsByCounterparty } from "../../../domain/my-share.js";
import type { MyShareLine } from "../../../domain/my-share.js";
import { Permission } from "../../../domain/permissions.js";
import type { ICrossBalanceRepository } from "../../../domain/repositories/cross-balance-repository.js";
import type { IExpenseParticipationRepository } from "../../../domain/repositories/expense-participation-repository.js";
import type { IExpenseRepository } from "../../../domain/repositories/expense-repository.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IHouseholdDebtCollectionRepository } from "../../../domain/repositories/household-debt-collection-repository.js";
import type { IHouseholdDebtRepository } from "../../../domain/repositories/household-debt-repository.js";
import type { ILoanPaymentRepository } from "../../../domain/repositories/loan-payment-repository.js";
import type { ILoanRepository } from "../../../domain/repositories/loan-repository.js";
import type { ISettlementRepository } from "../../../domain/repositories/settlement-repository.js";
import type { IShoppingListRepository } from "../../../domain/repositories/shopping-list-repository.js";
import { authorizeInGroup } from "../../guards/authorize-in-group.js";
import type { Logger } from "../../logging/logger.js";
import { log } from "../../logging/logger.js";
import { netsFromCrossBalances } from "../../net-balances.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { paymentPlan } from "../groups/payment-plan.js";
import type { SimplifiedPayment } from "../simplify-debts.js";
import { buildLines } from "./my-share-lines.js";
import type { MyShareSnapshot } from "./my-share-lines.js";

export interface MyShareDependencies {
    groups: IGroupRepository;
    memberships: IGroupMembershipRepository;
    crossBalances: ICrossBalanceRepository;
    expenses: IExpenseRepository;
    participations: IExpenseParticipationRepository;
    loans: ILoanRepository;
    loanPayments: ILoanPaymentRepository;
    debts: IHouseholdDebtRepository;
    collections: IHouseholdDebtCollectionRepository;
    settlements: ISettlementRepository;
    shoppingLists: IShoppingListRepository;
    logger?: Pick<Logger, "warn">;
}

export interface MyPayment extends SimplifiedPayment {
    role: "debtor" | "creditor";
}

export interface LoadedMyShare {
    groupId: string;
    userId: string;
    lines: MyShareLine[];
    rows: CrossBalance[];
    reconciled: boolean;
}

// Una escritura concurrente puede cambiar las fuentes entre la lectura de los saldos y la de las fuentes.
export const MAX_RECONCILE_ATTEMPTS = 3;

// La vista es personal: un administrador global que no pertenece al hogar no tiene parte que mostrar.
export async function authorizeMember(
    deps: Pick<MyShareDependencies, "groups" | "memberships">,
    context: AuthenticatedContext,
    groupId: string,
): Promise<{ groupId: string; userId: string }> {
    const { group, membership } = await authorizeInGroup({
        context,
        groupId,
        permission: Permission.RESOURCE_READ,
        groups: deps.groups,
        memberships: deps.memberships,
    });
    if (membership === null) throw new ForbiddenError("forbidden", "not_owner_or_member");
    return { groupId: group.id, userId: context.ownerUserId.toLowerCase() };
}

function liveNets(rows: readonly CrossBalance[], userId: string): Map<string, number> {
    const nets = new Map<string, number>();
    for (const row of rows) {
        const debt = row.debt();
        if (debt === null) continue;
        const cents = debt.amount.amountInCents;
        if (debt.creditorId === userId) nets.set(debt.debtorId, (nets.get(debt.debtorId) ?? 0) + cents);
        if (debt.debtorId === userId) nets.set(debt.creditorId, (nets.get(debt.creditorId) ?? 0) - cents);
    }
    return nets;
}

function sameNets(left: ReadonlyMap<string, number>, right: ReadonlyMap<string, number>): boolean {
    const keys = new Set([...left.keys(), ...right.keys()]);
    for (const key of keys) if ((left.get(key) ?? 0) !== (right.get(key) ?? 0)) return false;
    return true;
}

async function readSnapshot(deps: MyShareDependencies, groupId: string, userId: string): Promise<MyShareSnapshot> {
    const [expenses, loans, loanPayments, debts, collections, settlements, lists] = await Promise.all([
        deps.expenses.listInvolving(groupId, userId),
        deps.loans.findByGroup(groupId),
        deps.loanPayments.findByGroup(groupId),
        deps.debts.findNotCancelledInvolving(groupId, userId),
        deps.collections.findByGroup(groupId),
        deps.settlements.findVerifiedByGroup(groupId),
        deps.shoppingLists.findByGroup(groupId),
    ]);
    const participations = new Map<string, ExpenseParticipation[]>();
    for (const participation of await deps.participations.findForUserLines(groupId, userId)) {
        const list = participations.get(participation.expenseId) ?? [];
        list.push(participation);
        participations.set(participation.expenseId, list);
    }
    return {
        expenses,
        participations,
        loans,
        loanPayments,
        debts,
        collections,
        settlements,
        shoppingListNames: new Map(lists.map((list) => [list.id, list.name])),
    };
}

export async function pendingPaymentsOf(
    deps: MyShareDependencies,
    groupId: string,
    userId: string,
    rows: readonly CrossBalance[],
): Promise<MyPayment[]> {
    const members = await deps.memberships.findByGroup(groupId);
    const plan = paymentPlan(
        netsFromCrossBalances(
            rows,
            members.map((member) => member.userId),
        ),
    );
    return plan.flatMap((payment): MyPayment[] => {
        if (payment.debtorId === userId) return [{ ...payment, role: "debtor" }];
        if (payment.creditorId === userId) return [{ ...payment, role: "creditor" }];
        return [];
    });
}

export async function loadMyShare(deps: MyShareDependencies, groupId: string, userId: string): Promise<LoadedMyShare> {
    let attempt = 0;
    for (;;) {
        attempt += 1;
        const rows = await deps.crossBalances.findByGroup(groupId);
        const lines = buildLines(await readSnapshot(deps, groupId, userId), userId);
        const reconciled = sameNets(netsByCounterparty(lines), liveNets(rows, userId));
        if (reconciled || attempt >= MAX_RECONCILE_ATTEMPTS) {
            if (!reconciled) (deps.logger ?? log).warn("my_share_not_reconciled", { groupId, userId });
            return { groupId, userId, lines, rows, reconciled };
        }
    }
}
