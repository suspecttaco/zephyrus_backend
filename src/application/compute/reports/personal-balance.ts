import type { ComputeInput, ComputeOutput } from "../../compute-pool.js";
import { compareIds, percentOf } from "./shared.js";

export function personalBalance({
    accounts,
    installmentDebtInCents,
}: ComputeInput<"reports.personal-balance">): ComputeOutput<"reports.personal-balance"> {
    let assetsInCents = 0;
    let creditUsedInCents = 0;
    let creditBalanceInFavorInCents = 0;
    let creditReservedInCents = 0;
    let creditLimitInCents = 0;
    const rows = accounts.map((account) => {
        if (account.type !== "CREDIT") {
            assetsInCents += account.balanceInCents;
            return {
                ...account,
                creditLimitInCents: null,
                usedCreditInCents: null,
                balanceInFavorInCents: null,
                availableCreditInCents: null,
            };
        }
        const limit = account.creditLimitInCents ?? 0;
        const used = Math.max(account.balanceInCents, 0);
        creditUsedInCents += used;
        creditBalanceInFavorInCents += Math.max(-account.balanceInCents, 0);
        creditReservedInCents += account.installmentReservedInCents;
        creditLimitInCents += limit;
        return {
            ...account,
            creditLimitInCents: limit,
            usedCreditInCents: used,
            balanceInFavorInCents: Math.max(-account.balanceInCents, 0),
            availableCreditInCents: limit - used - account.installmentReservedInCents,
        };
    });
    rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : compareIds(a.id, b.id)));
    return {
        accounts: rows,
        assetsInCents,
        creditUsedInCents,
        creditBalanceInFavorInCents,
        creditLimitInCents,
        availableCreditInCents: creditLimitInCents - creditUsedInCents - creditReservedInCents,
        creditUtilizationPercent:
            creditLimitInCents === 0 ? null : percentOf(creditUsedInCents + creditReservedInCents, creditLimitInCents),
        installmentDebtInCents,
        netWorthInCents: assetsInCents + creditBalanceInFavorInCents - creditUsedInCents,
    };
}
