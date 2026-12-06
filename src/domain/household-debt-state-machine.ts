import { HouseholdDebtStatus } from "./enums.js";
import { InvalidHouseholdDebtTransitionError } from "./errors.js";

const { ACTIVE, DISPUTED, SETTLED, CANCELLED } = HouseholdDebtStatus;

export type HouseholdDebtActor = "debtor" | "creditor" | "system";

type TransitionTable = Readonly<
    Record<HouseholdDebtStatus, Readonly<Partial<Record<HouseholdDebtStatus, readonly HouseholdDebtActor[]>>>>
>;

// El actor "creditor" incluye al gestor del hogar: quién es el solicitante lo decide la política de aplicación.
export const HOUSEHOLD_DEBT_TRANSITIONS: TransitionTable = {
    [ACTIVE]: { [DISPUTED]: ["debtor"], [SETTLED]: ["system"], [CANCELLED]: ["creditor"] },
    [DISPUTED]: { [ACTIVE]: ["debtor", "creditor"], [CANCELLED]: ["creditor"] },
    [SETTLED]: {},
    [CANCELLED]: {},
};

export function canTransition(from: HouseholdDebtStatus, to: HouseholdDebtStatus, actor: HouseholdDebtActor): boolean {
    return HOUSEHOLD_DEBT_TRANSITIONS[from][to]?.includes(actor) === true;
}

export function assertTransition(from: HouseholdDebtStatus, to: HouseholdDebtStatus, actor: HouseholdDebtActor): void {
    if (!canTransition(from, to, actor)) {
        throw new InvalidHouseholdDebtTransitionError("the debt cannot make that status change");
    }
}
