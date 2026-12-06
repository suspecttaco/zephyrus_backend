import type { ChargeInstallment } from "../../src/application/use-cases/installment-purchases/charge-installment.js";

export const noCharge: Pick<ChargeInstallment, "execute"> = {
    execute: () => Promise.resolve({ charged: 0 }),
};
