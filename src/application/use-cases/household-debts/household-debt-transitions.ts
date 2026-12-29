import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { DisputeAction, HouseholdDebt } from "../../../domain/entities/household-debt.js";
import { ForbiddenError } from "../../../domain/errors.js";
import { Permission } from "../../../domain/permissions.js";
import { Money } from "../../../domain/value-objects/money.js";
import type { CrossBalanceLedger } from "../../cross-balance-ledger.js";
import { requireUpcomingDueDate } from "../../debt-due-date.js";
import { fixedTimeZoneResolver, type TimeZoneResolver } from "../../time-zone-resolver.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { householdDebtSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { authorizeDebtLocked } from "./household-debt-access.js";
import type { HouseholdDebtAccessRepositories, HouseholdDebtRole } from "./household-debt-access.js";
import type { HouseholdDebtFact, HouseholdDebtNotifier } from "./household-debt-notifier.js";

export interface DebtTransitionDependencies {
    access: HouseholdDebtAccessRepositories;
    ledger: CrossBalanceLedger;
    notifier: HouseholdDebtNotifier;
    unitOfWork?: UnitOfWork;
    domainEvents?: DomainEventRecorder;
    now?: () => Date;
}

export interface DebtTransitionResult {
    debt: HouseholdDebt;
    role: HouseholdDebtRole;
}

interface Transition {
    context: AuthenticatedContext;
    debtId: string;
    // Quién puede pedirla; el resto de quienes ven la deuda recibe 403.
    allowed: (role: HouseholdDebtRole) => boolean;
    apply: (debt: HouseholdDebt, at: Date) => HouseholdDebt;
    eventType: (typeof DomainEventType)[keyof typeof DomainEventType];
    fact: HouseholdDebtFact;
    payload?: Record<string, string>;
    // Anular o cancelar por disputa devuelve al libro todo lo que la deuda sumó.
    reversesLedger: boolean;
}

const byCreditorSide = (role: HouseholdDebtRole): boolean => role === "creditor" || role === "manager";
const byDebtor = (role: HouseholdDebtRole): boolean => role === "debtor";

async function runTransition(deps: DebtTransitionDependencies, transition: Transition): Promise<DebtTransitionResult> {
    const unitOfWork = deps.unitOfWork ?? directUnitOfWork;
    const domainEvents = deps.domainEvents ?? noopDomainEventRecorder;
    const now = deps.now ?? (() => new Date());
    const { context } = transition;
    return unitOfWork.run(async () => {
        const { debt, debtRole } = await authorizeDebtLocked(
            deps.access,
            deps.ledger,
            context,
            transition.debtId,
            Permission.RESOURCE_WRITE_OWN,
        );
        if (!transition.allowed(debtRole)) throw new ForbiddenError("forbidden");
        const at = now();
        const updated = transition.apply(debt, at);
        await deps.access.debts.save(updated);
        if (transition.reversesLedger) {
            await deps.ledger.reverseDebt(
                debt.groupId,
                debt.debtorUserId,
                debt.creditorUserId,
                Money.fromCents(debt.remainingInCents),
            );
        }
        await deps.notifier.notify({
            debt: updated,
            actorId: context.ownerUserId,
            fact: transition.fact,
            amountInCents: debt.remainingInCents,
            at,
            occurrence: transition.fact === "cancelled" ? undefined : at.toISOString(),
        });
        await domainEvents.record({
            type: transition.eventType,
            aggregateId: debt.id,
            groupId: debt.groupId,
            context,
            payload: transition.payload,
            before: householdDebtSnapshot(debt),
            after: householdDebtSnapshot(updated),
        });
        return { debt: updated, role: debtRole };
    });
}

export class DisputeHouseholdDebt {
    constructor(private readonly deps: DebtTransitionDependencies) {}

    execute(input: { context: AuthenticatedContext; debtId: string; reason: string }): Promise<DebtTransitionResult> {
        return runTransition(this.deps, {
            ...input,
            allowed: byDebtor,
            apply: (debt, at) => debt.dispute(input.reason, at),
            eventType: DomainEventType.HOUSEHOLD_DEBT_DISPUTED,
            fact: "disputed",
            reversesLedger: false,
        });
    }
}

export class WithdrawHouseholdDebtDispute {
    constructor(private readonly deps: DebtTransitionDependencies) {}

    execute(input: { context: AuthenticatedContext; debtId: string }): Promise<DebtTransitionResult> {
        return runTransition(this.deps, {
            ...input,
            allowed: byDebtor,
            apply: (debt, at) => debt.withdrawDispute(at),
            eventType: DomainEventType.HOUSEHOLD_DEBT_DISPUTE_WITHDRAWN,
            fact: "dispute_withdrawn",
            reversesLedger: false,
        });
    }
}

export class ResolveHouseholdDebtDispute {
    constructor(private readonly deps: DebtTransitionDependencies) {}

    execute(input: {
        context: AuthenticatedContext;
        debtId: string;
        action: DisputeAction;
    }): Promise<DebtTransitionResult> {
        return runTransition(this.deps, {
            ...input,
            allowed: byCreditorSide,
            apply: (debt, at) => debt.resolveDispute(input.action, at),
            eventType: DomainEventType.HOUSEHOLD_DEBT_DISPUTE_RESOLVED,
            fact: "dispute_resolved",
            payload: { action: input.action },
            reversesLedger: input.action === "CANCEL",
        });
    }
}

// Sin libro ni avisos: la fecha no cambia lo que se debe, solo cuándo se recuerda.
export class SetHouseholdDebtDueDate {
    constructor(
        private readonly deps: DebtTransitionDependencies,
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    execute(input: {
        context: AuthenticatedContext;
        debtId: string;
        dueDate: string | null;
    }): Promise<DebtTransitionResult> {
        const unitOfWork = this.deps.unitOfWork ?? directUnitOfWork;
        const domainEvents = this.deps.domainEvents ?? noopDomainEventRecorder;
        const now = this.deps.now ?? (() => new Date());
        const { context } = input;
        return unitOfWork.run(async () => {
            const { debt, debtRole } = await authorizeDebtLocked(
                this.deps.access,
                this.deps.ledger,
                context,
                input.debtId,
                Permission.RESOURCE_WRITE_OWN,
            );
            if (!byCreditorSide(debtRole)) throw new ForbiddenError("forbidden");
            const at = now();
            const dueDate =
                input.dueDate === null
                    ? null
                    : await requireUpcomingDueDate(this.zones, context.ownerUserId, input.dueDate, at);
            const updated = debt.withDueDate(dueDate, at);
            await this.deps.access.debts.save(updated);
            await domainEvents.record({
                type: DomainEventType.HOUSEHOLD_DEBT_DUE_DATE_CHANGED,
                aggregateId: debt.id,
                groupId: debt.groupId,
                context,
                before: householdDebtSnapshot(debt),
                after: householdDebtSnapshot(updated),
            });
            return { debt: updated, role: debtRole };
        });
    }
}

export class CancelHouseholdDebt {
    constructor(private readonly deps: DebtTransitionDependencies) {}

    execute(input: { context: AuthenticatedContext; debtId: string }): Promise<DebtTransitionResult> {
        return runTransition(this.deps, {
            ...input,
            allowed: byCreditorSide,
            apply: (debt, at) => debt.cancel(at),
            eventType: DomainEventType.HOUSEHOLD_DEBT_CANCELLED,
            fact: "cancelled",
            reversesLedger: true,
        });
    }
}
