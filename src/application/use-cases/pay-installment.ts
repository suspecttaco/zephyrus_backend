import { InstallmentCycleChargedError, NotFoundError } from "../../domain/errors.js";
import type { IInstallmentPurchaseRepository } from "../../domain/repositories/installment-purchase-repository.js";

// El frontend comprueba su catálogo leyendo este bloque, por eso conserva ambos textos mientras exista la ruta.
const CONFLICT_MESSAGES = {
    CYCLE_CHARGED: "the installment of the current cycle is already charged",
    CHARGED_FOR_CLOSING_CYCLE: "an installment of this purchase was already charged for the cycle that closes today",
} as const;

// La mensualidad se carga sola al abrir el ciclo: pagarla a mano ya no escribe nada.
export class PayInstallment {
    constructor(private readonly purchases: Pick<IInstallmentPurchaseRepository, "findById">) {}

    async execute(input: { purchaseId: string }): Promise<never> {
        const purchase = await this.purchases.findById(input.purchaseId);
        if (!purchase) throw new NotFoundError("installment purchase not found");
        purchase.assertCanPayInstallment();
        throw new InstallmentCycleChargedError("CYCLE_CHARGED", CONFLICT_MESSAGES.CYCLE_CHARGED);
    }
}
