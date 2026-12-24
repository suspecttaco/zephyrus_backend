import { ExpenseRejectedError } from "../../../domain/errors.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";

export interface ExpenseMembers {
    paidBy?: string;
    split: readonly { userId: string }[];
    splitField: "split" | "participants";
    // Quien ya figuraba en el gasto puede seguir aunque su cuenta esté eliminada.
    keep?: ReadonlySet<string>;
}

// El pagador va primero: el campo informado es el del primer usuario que falle.
export async function requireExpenseMembers(
    memberships: Pick<IGroupMembershipRepository, "find" | "findActive">,
    groupId: string,
    { paidBy, split, splitField, keep }: ExpenseMembers,
): Promise<void> {
    const entries = [
        ...(paidBy === undefined ? [] : [{ userId: paidBy, field: "paidBy" }]),
        ...split.map((entry, index) => ({ userId: entry.userId, field: `${splitField}.${String(index)}.userId` })),
    ];
    const checked = new Set<string>();
    for (const { userId, field } of entries) {
        if (checked.has(userId)) continue;
        checked.add(userId);
        const found = keep?.has(userId.toLowerCase())
            ? await memberships.find(groupId, userId)
            : await memberships.findActive(groupId, userId);
        if (!found) {
            throw new ExpenseRejectedError("not_a_member", field, "user does not belong to the group");
        }
    }
}
