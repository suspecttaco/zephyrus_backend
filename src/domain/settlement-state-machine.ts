import { SettlementStatus } from "./enums.js";
import { InvalidSettlementTransitionError } from "./errors.js";

export type SettlementActor = "debtor" | "creditor";

const { CALCULATED_PENDING, NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED, CANCELLED } = SettlementStatus;

type TransitionTable = Readonly<
    Record<SettlementStatus, Readonly<Partial<Record<SettlementStatus, readonly SettlementActor[]>>>>
>;

// Cada celda lista los actores de la liquidación que pueden hacer la transición; el administrador del hogar se suma
// en la política de aplicación y no se repite aquí.
export const SETTLEMENT_TRANSITIONS: TransitionTable = {
    [CALCULATED_PENDING]: { [NOTIFIED]: ["creditor"], [CANCELLED]: ["creditor"] },
    [NOTIFIED]: { [PAID_UNDER_REVIEW]: ["debtor"], [CANCELLED]: ["creditor"] },
    [PAID_UNDER_REVIEW]: {
        [CALCULATED_PENDING]: ["creditor"],
        [VERIFIED_SETTLED]: ["creditor"],
        [CANCELLED]: ["creditor"],
    },
    [VERIFIED_SETTLED]: {},
    [CANCELLED]: {},
};

export function allowedTransitions(from: SettlementStatus): readonly SettlementStatus[] {
    return Object.values(SettlementStatus).filter((to) => SETTLEMENT_TRANSITIONS[from][to] !== undefined);
}

export function actorsFor(from: SettlementStatus, to: SettlementStatus): readonly SettlementActor[] | null {
    return SETTLEMENT_TRANSITIONS[from][to] ?? null;
}

export function assertTransition(from: SettlementStatus, to: SettlementStatus): void {
    if (actorsFor(from, to) === null) {
        throw new InvalidSettlementTransitionError("the settlement cannot make that status change");
    }
}
