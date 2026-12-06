import { computeSplit } from "../../../domain/expense-split.js";
import type { SplitRequest } from "../../../domain/expense-split.js";
import type { CreateExpenseForGroup } from "./create-expense-for-group.js";
import type { CreateExpenseForGroupInput, ExpenseWithParticipations } from "./create-expense-for-group.js";

export interface SplitExpenseInput extends Omit<CreateExpenseForGroupInput, "split"> {
    split: SplitRequest;
}

// No abre transacción ni toca saldos: delega en CreateExpenseForGroup para que sea idéntico a POST /gastos.
export class SplitExpense {
    constructor(private readonly createExpenseForGroup: CreateExpenseForGroup) {}

    execute(input: SplitExpenseInput): Promise<ExpenseWithParticipations> {
        return this.createExpenseForGroup.execute({
            ...input,
            split: () => computeSplit(input.amountInCents, input.split),
        });
    }
}
