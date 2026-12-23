import { ExpenseRejectedError } from "../../../domain/errors.js";
import { computeSplit } from "../../../domain/expense-split.js";
import type { SplitPart, SplitRequest } from "../../../domain/expense-split.js";
import { fingerprintOf } from "../../fingerprint.js";
import type { CreateExpenseForGroup } from "./create-expense-for-group.js";
import type { CreatedExpenseForGroup, CreateExpenseForGroupInput } from "./create-expense-for-group.js";

export interface SplitExpenseInput extends Omit<CreateExpenseForGroupInput, "split" | "splitField" | "idempotency"> {
    split: SplitRequest;
    idempotencyKey?: string;
}

// No abre transacción ni toca saldos: delega en CreateExpenseForGroup para que sea idéntico a POST /gastos.
export class SplitExpense {
    constructor(private readonly createExpenseForGroup: CreateExpenseForGroup) {}

    execute({ idempotencyKey, ...input }: SplitExpenseInput): Promise<CreatedExpenseForGroup> {
        return this.createExpenseForGroup.execute({
            ...input,
            split: () => sharesOf(input.amountInCents, input.split),
            splitField: "participants",
            idempotency:
                idempotencyKey === undefined
                    ? undefined
                    : { key: idempotencyKey, fingerprint: fingerprintOfSplit(input) },
        });
    }
}

function sharesOf(amountInCents: number, request: SplitRequest): SplitPart[] {
    const parts = computeSplit(amountInCents, request);
    if (request.type !== "exact" && parts.some((part) => part.amountInCents === 0)) {
        throw new ExpenseRejectedError("share_below_minimum", "participants", "every share must be at least one cent");
    }
    return parts;
}

// El orden de los participantes se conserva: decide quién recibe los centavos sobrantes.
function fingerprintOfSplit(input: Omit<SplitExpenseInput, "idempotencyKey">): string {
    return fingerprintOf({
        groupId: input.groupId.toLowerCase(),
        categoryId: input.categoryId.toLowerCase(),
        description: input.description,
        notes: input.notes ?? null,
        amountInCents: input.amountInCents,
        date: input.date,
        paidBy: input.paidBy?.toLowerCase(),
        splitType: input.split.type,
        participants: input.split.participants.map((entry) => ({ ...entry, userId: entry.userId.toLowerCase() })),
    });
}
