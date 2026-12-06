import type { DebtCollection } from "../../../domain/entities/debt-collection.js";
import type { Movement } from "../../../domain/entities/movement.js";
import type { PersonalDebt } from "../../../domain/entities/personal-debt.js";
import { MovementType } from "../../../domain/enums.js";
import type { RequestContext } from "../../request-context.js";
import type { RegisterMovement } from "../register-movement.js";
import { describeDebtMovement } from "./debt-rules.js";

// El INCOME comparte las guardas de RegisterMovement (propiedad, saldo, bloqueo) y queda enlazado al cobro.
export class RecordCollectionIncome {
    constructor(private readonly registerMovement: RegisterMovement) {}

    execute(input: {
        context: RequestContext;
        debt: PersonalDebt;
        collection: DebtCollection;
        contactName: string;
        date: Date;
    }): Promise<Movement> {
        const prefix = input.debt.isCashLoan ? "Devolucion" : "Cobro";
        return this.registerMovement.execute({
            accountId: input.collection.accountId,
            type: MovementType.INCOME,
            amountInCents: input.collection.amountInCents,
            description: describeDebtMovement(prefix, input.debt.concept, input.contactName),
            date: input.date,
            context: input.context,
            debtCollectionId: input.collection.id,
        });
    }
}
