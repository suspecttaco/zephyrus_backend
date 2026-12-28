import type { SettlementPayment } from "../../../domain/entities/settlement-payment.js";
import type { GroupRole, SettlementStatus } from "../../../domain/enums.js";
import { ForbiddenError } from "../../../domain/errors.js";
import { Permission, canInGroup } from "../../../domain/permissions.js";
import { actorsFor } from "../../../domain/settlement-state-machine.js";
import type { AuthenticatedContext } from "../../request-context.js";

// Corre antes de validar la transición (403 gana a 409): para un par inválido `actorsFor` es null y solo cuenta la
// pertenencia, de modo que un tercero sin gestión recibe 403 siempre.
export function authorizeTransitionActor(
    settlement: SettlementPayment,
    from: SettlementStatus,
    to: SettlementStatus,
    context: AuthenticatedContext,
    role: GroupRole,
): void {
    if (canInGroup(role, Permission.RESOURCE_MANAGE)) return;
    const allowed = actorsFor(from, to);
    const isDebtor = settlement.fromUserId === context.ownerUserId;
    const isCreditor = settlement.toUserId === context.ownerUserId;
    if (allowed === null) {
        if (isDebtor || isCreditor) return;
    } else if ((isDebtor && allowed.includes("debtor")) || (isCreditor && allowed.includes("creditor"))) {
        return;
    }
    throw new ForbiddenError("forbidden");
}
