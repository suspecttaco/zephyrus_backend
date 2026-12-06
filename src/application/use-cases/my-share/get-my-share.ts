import { summarizeMyShare } from "../../../domain/my-share.js";
import type { MyShareTotals } from "../../../domain/my-share.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { authorizeMember, loadMyShare, pendingPaymentsOf } from "./my-share-loader.js";
import type { MyPayment, MyShareDependencies } from "./my-share-loader.js";

export interface MyShareSummary extends MyShareTotals {
    groupId: string;
    userId: string;
    pendingPayments: MyPayment[];
    reconciled: boolean;
    generatedAt: Date;
}

// Sin GroupViewCache: lo que depende del solicitante nunca se cachea (group-view-cache.ts) y el cuadre exige fuentes vivas.
export class GetMyShare {
    constructor(
        private readonly deps: MyShareDependencies,
        private readonly now: () => Date = () => new Date(),
    ) {}

    async execute(input: { context: AuthenticatedContext; groupId: string }): Promise<MyShareSummary> {
        const { groupId, userId } = await authorizeMember(this.deps, input.context, input.groupId);
        const loaded = await loadMyShare(this.deps, groupId, userId);
        return {
            ...summarizeMyShare(loaded.lines),
            groupId,
            userId,
            pendingPayments: await pendingPaymentsOf(this.deps, groupId, userId, loaded.rows),
            reconciled: loaded.reconciled,
            generatedAt: this.now(),
        };
    }
}
