import { DomainAggregate } from "./domain-event-types.js";

// Record exhaustivo: añadir un agregado sin clasificarlo no compila.
export const AGGREGATE_SCOPE: Readonly<Record<DomainAggregate, "personal" | "shared">> = {
    [DomainAggregate.ACCOUNT]: "personal",
    [DomainAggregate.MOVEMENT]: "personal",
    [DomainAggregate.INSTALLMENT_PURCHASE]: "personal",
    [DomainAggregate.CONTACT]: "personal",
    [DomainAggregate.PERSONAL_DEBT]: "personal",
    [DomainAggregate.HOUSEHOLD_DEBT]: "personal",
    [DomainAggregate.RECURRING_PAYMENT]: "personal",
    // Privacidad: ningún administrador audita las preferencias de otro usuario.
    [DomainAggregate.USER_PREFERENCES]: "personal",
    [DomainAggregate.EXPENSE]: "shared",
    [DomainAggregate.PARTICIPATION]: "shared",
    [DomainAggregate.SETTLEMENT]: "shared",
    // Administrativo (user.role_changed): es lo que el administrador audita.
    [DomainAggregate.USER]: "shared",
    [DomainAggregate.LOAN]: "shared",
    [DomainAggregate.INVESTMENT]: "shared",
    [DomainAggregate.SHOPPING_LIST]: "shared",
};

export const PERSONAL_AGGREGATES: readonly DomainAggregate[] = (
    Object.keys(AGGREGATE_SCOPE) as DomainAggregate[]
).filter((aggregate) => AGGREGATE_SCOPE[aggregate] === "personal");

export function isPersonalAggregate(aggregate: string): boolean {
    return (PERSONAL_AGGREGATES as readonly string[]).includes(aggregate);
}
