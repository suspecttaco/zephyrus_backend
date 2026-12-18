import { civilToIso, daysBetween, type CivilDate } from "../../../domain/civil-date.js";
import type { Account } from "../../../domain/entities/account.js";
import type { RecurringPayment } from "../../../domain/entities/recurring-payment.js";
import type { MovementCategory } from "../../../domain/enums.js";
import { DomainValidationError } from "../../../domain/errors.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { Page } from "../../../domain/repositories/pagination.js";
import type { IRecurringPaymentRepository } from "../../../domain/repositories/recurring-payment-repository.js";
import { compareCivil, occurrencesBetween } from "../../../domain/recurring-schedule.js";
import { todayIn } from "../../business-date.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import { requireOwnedRecurringPayment } from "./recurring-payment-rules.js";
import { requireOwnedAccount } from "../../require-owned-account.js";
import { postingInfo } from "../../posting-info.js";
import type { Posting } from "../../posting-info.js";
import type { RequestContext } from "../../request-context.js";

export const MAX_OCCURRENCE_RANGE_DAYS = 366;

export type OccurrenceStatus = "CONFIRMED" | "OVERDUE" | "UPCOMING";

export interface RecurringOccurrence {
    paymentId: string;
    name: string;
    date: CivilDate;
    amountInCents: number;
    accountId: string;
    category: MovementCategory | null;
    status: OccurrenceStatus;
    movementId: string | null;
    posting: Posting | null;
}

export class ListRecurringPaymentOccurrences {
    constructor(
        private readonly payments: IRecurringPaymentRepository,
        private readonly accounts: Pick<IAccountRepository, "findByUser" | "findById">,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute(input: {
        context: RequestContext;
        from: CivilDate;
        to: CivilDate;
        accountId?: string;
        paymentId?: string;
        page: number;
        limit: number;
    }): Promise<Page<RecurringOccurrence>> {
        const span = daysBetween(input.from, input.to);
        if (span <= 0) throw new DomainValidationError("from must be earlier than to");
        if (span > MAX_OCCURRENCE_RANGE_DAYS) {
            throw new DomainValidationError(`the range cannot exceed ${String(MAX_OCCURRENCE_RANGE_DAYS)} days`);
        }
        // Un filtro por un pago o una cuenta ajenos o inexistentes responde 404, igual que usarlos en una ruta.
        if (input.paymentId !== undefined) {
            await requireOwnedRecurringPayment(this.payments, input.paymentId, input.context.ownerUserId);
        }
        if (input.accountId !== undefined) {
            await requireOwnedAccount(this.accounts, input.accountId, input.context.ownerUserId);
        }
        const zone = await this.zones.forUser(input.context.ownerUserId);
        const today = todayIn(this.now(), zone);
        const owned = await this.payments.findAllByUser(input.context.ownerUserId);
        const selected =
            input.paymentId === undefined ? owned : owned.filter((payment) => payment.id === input.paymentId);
        const confirmed = await this.payments.findConfirmedOccurrences(
            selected.map((payment) => payment.id),
            input.from,
            input.to,
        );
        const accounts = new Map<string, Account>(
            (await this.accounts.findByUser(input.context.ownerUserId)).map((account) => [account.id, account]),
        );

        const items: RecurringOccurrence[] = [];
        for (const payment of selected) {
            const done = new Map(
                confirmed
                    .filter((entry) => entry.paymentId === payment.id)
                    .map((entry) => [civilToIso(entry.occurrenceDate), entry]),
            );
            const dates = occurrencesBetween(payment.schedule, input.from, input.to);
            for (const date of dates) {
                const match = done.get(civilToIso(date));
                if (match) continue;
                items.push(this.projected(payment, date, today));
            }
            for (const entry of done.values()) {
                const { movement } = entry;
                const account = accounts.get(movement.accountId);
                items.push({
                    paymentId: payment.id,
                    name: payment.name,
                    date: entry.occurrenceDate,
                    amountInCents: movement.amount.amountInCents,
                    accountId: movement.accountId,
                    category: movement.category,
                    status: "CONFIRMED",
                    movementId: movement.id,
                    posting: account ? postingInfo(movement, account, today, zone) : null,
                });
            }
        }

        const matching = items
            .filter((item) => input.accountId === undefined || item.accountId === input.accountId.toLowerCase())
            .sort(
                (a, b) =>
                    compareCivil(a.date, b.date) ||
                    (a.paymentId < b.paymentId ? -1 : a.paymentId > b.paymentId ? 1 : 0),
            );
        const start = (input.page - 1) * input.limit;
        return { items: matching.slice(start, start + input.limit), total: matching.length };
    }

    private projected(payment: RecurringPayment, date: CivilDate, today: CivilDate): RecurringOccurrence {
        return {
            paymentId: payment.id,
            name: payment.name,
            date,
            amountInCents: payment.amount.amountInCents,
            accountId: payment.accountId,
            category: payment.category,
            status: compareCivil(date, today) < 0 ? "OVERDUE" : "UPCOMING",
            movementId: null,
            posting: null,
        };
    }
}
