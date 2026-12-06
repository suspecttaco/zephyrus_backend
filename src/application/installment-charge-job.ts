export const INSTALLMENT_CHARGE_JOB = "installment.charge";

export const installmentChargeJobId = (purchaseId: string, installmentNumber: number, day: string): string =>
    `charge-${purchaseId}-${String(installmentNumber)}-${day}`;
