import { AccountType } from "../domain/enums.js";
import type { Account } from "../domain/entities/account.js";
import type { InstallmentPurchase } from "../domain/entities/installment-purchase.js";
import { safeSum } from "./safe-sum.js";

export interface CardDebt {
    installmentDebtInCents: number;
    totalDebtInCents: number;
}

export function cardDebtOf(account: Account, activePurchases: readonly InstallmentPurchase[]): CardDebt {
    const installmentDebtInCents = safeSum(activePurchases.map((purchase) => purchase.remainingDebt.amountInCents));
    const totalDebtInCents =
        account.type === AccountType.CREDIT
            ? safeSum([Math.max(account.currentBalance.amountInCents, 0), installmentDebtInCents])
            : 0;
    return { installmentDebtInCents, totalDebtInCents };
}
