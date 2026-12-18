import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { Page } from "../../../domain/repositories/pagination.js";
import type {
    IRecurringPaymentRepository,
    RecurringPaymentSearchQuery,
} from "../../../domain/repositories/recurring-payment-repository.js";
import { todayIn } from "../../business-date.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import type { RequestContext } from "../../request-context.js";
import { requireOwnedAccount } from "../../require-owned-account.js";
import { withNextDueDates } from "./recurring-payment-rules.js";
import type { RecurringPaymentView } from "./recurring-payment-rules.js";

export class ListRecurringPayments {
    constructor(
        private readonly payments: IRecurringPaymentRepository,
        private readonly accounts: Pick<IAccountRepository, "findById">,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute(input: {
        context: RequestContext;
        query: Omit<RecurringPaymentSearchQuery, "userId">;
    }): Promise<Page<RecurringPaymentView>> {
        // Un filtro por una cuenta ajena o inexistente responde 404, igual que usarla en el cuerpo: no revela su existencia.
        if (input.query.accountId !== undefined) {
            await requireOwnedAccount(this.accounts, input.query.accountId, input.context.ownerUserId);
        }
        const page = await this.payments.search({ ...input.query, userId: input.context.ownerUserId });
        const zone = await this.zones.forUser(input.context.ownerUserId);
        return {
            items: await withNextDueDates(this.payments, page.items, todayIn(this.now(), zone)),
            total: page.total,
        };
    }
}
