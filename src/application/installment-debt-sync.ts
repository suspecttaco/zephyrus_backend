import type { InstallmentPurchase } from "../domain/entities/installment-purchase.js";

// Puerto de las compras a plazos hacia las deudas personales; sin deudas conectadas no hace nada.
export interface InstallmentDebtSync {
    // `ipAddress` es la de la petición que provoca el cambio; el barrido automático no tiene.
    sync(purchase: InstallmentPurchase, origin?: { ipAddress?: string | null }): Promise<void>;
}

export const noInstallmentDebtSync: InstallmentDebtSync = {
    sync: () => Promise.resolve(),
};
