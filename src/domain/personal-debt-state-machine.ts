import { PersonalDebtStatus } from "./enums.js";
import { InvalidPersonalDebtTransitionError } from "./errors.js";

const { ACTIVE, SETTLED, CANCELLED } = PersonalDebtStatus;

type TransitionTable = Readonly<Record<PersonalDebtStatus, Readonly<Partial<Record<PersonalDebtStatus, true>>>>>;

export const DEBT_TRANSITIONS: TransitionTable = {
    [ACTIVE]: { [SETTLED]: true, [CANCELLED]: true },
    [SETTLED]: {},
    [CANCELLED]: {},
};

export function canTransition(from: PersonalDebtStatus, to: PersonalDebtStatus): boolean {
    return DEBT_TRANSITIONS[from][to] === true;
}

export function assertTransition(from: PersonalDebtStatus, to: PersonalDebtStatus): void {
    if (!canTransition(from, to)) {
        throw new InvalidPersonalDebtTransitionError("the debt cannot make that status change");
    }
}
