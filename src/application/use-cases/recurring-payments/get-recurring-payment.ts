import type { IRecurringPaymentRepository } from "../../../domain/repositories/recurring-payment-repository.js";
import { todayIn } from "../../business-date.js";
import type { RequestContext } from "../../request-context.js";
import { requireOwnedRecurringPayment, withNextDueDates } from "./recurring-payment-rules.js";
import type { RecurringPaymentView } from "./recurring-payment-rules.js";

export class GetRecurringPayment {
    constructor(
        private readonly payments: IRecurringPaymentRepository,
        private readonly now: () => Date = () => new Date(),
    ) {}

    async execute(input: { context: RequestContext; paymentId: string }): Promise<RecurringPaymentView> {
        const payment = await requireOwnedRecurringPayment(this.payments, input.paymentId, input.context.ownerUserId);
        const [view] = await withNextDueDates(this.payments, [payment], todayIn(this.now()));
        return view;
    }
}
