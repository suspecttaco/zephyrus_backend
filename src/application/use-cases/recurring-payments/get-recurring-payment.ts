import type { IRecurringPaymentRepository } from "../../../domain/repositories/recurring-payment-repository.js";
import { todayIn } from "../../business-date.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import type { RequestContext } from "../../request-context.js";
import { requireOwnedRecurringPayment, withNextDueDates } from "./recurring-payment-rules.js";
import type { RecurringPaymentView } from "./recurring-payment-rules.js";

export class GetRecurringPayment {
    constructor(
        private readonly payments: IRecurringPaymentRepository,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute(input: { context: RequestContext; paymentId: string }): Promise<RecurringPaymentView> {
        const payment = await requireOwnedRecurringPayment(this.payments, input.paymentId, input.context.ownerUserId);
        const zone = await this.zones.forUser(input.context.ownerUserId);
        const [view] = await withNextDueDates(this.payments, [payment], todayIn(this.now(), zone));
        return view;
    }
}
