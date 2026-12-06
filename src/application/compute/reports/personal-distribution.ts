import type { ComputeInput, ComputeOutput } from "../../compute-pool.js";
import { compareIds, percentOf } from "./shared.js";

const UNCATEGORIZED = "OTHER";

export function personalDistribution({
    accounts,
    movements,
}: ComputeInput<"reports.personal-distribution">): ComputeOutput<"reports.personal-distribution"> {
    const names = new Map(accounts.map((account) => [account.id, account.name]));
    const byAccount = new Map<string, number>();
    const byCategory = new Map<string, number>();
    let totalInCents = 0;
    for (const movement of movements) {
        if (!names.has(movement.accountId)) continue;
        totalInCents += movement.amountInCents;
        byAccount.set(movement.accountId, (byAccount.get(movement.accountId) ?? 0) + movement.amountInCents);
        const category = movement.category ?? UNCATEGORIZED;
        byCategory.set(category, (byCategory.get(category) ?? 0) + movement.amountInCents);
    }
    return {
        totalInCents,
        byAccount: [...byAccount]
            .map(([accountId, total]) => ({
                accountId,
                name: names.get(accountId) ?? "",
                totalInCents: total,
                percent: percentOf(total, totalInCents),
            }))
            .sort((a, b) => b.totalInCents - a.totalInCents || compareIds(a.accountId, b.accountId)),
        byCategory: [...byCategory]
            .map(([category, total]) => ({ category, totalInCents: total, percent: percentOf(total, totalInCents) }))
            .sort((a, b) => b.totalInCents - a.totalInCents || compareIds(a.category, b.category)),
    };
}
