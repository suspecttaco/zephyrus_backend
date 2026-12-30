import { OTHER_PERSONAL_CATEGORY } from "../../../domain/category-list.js";
import { randomUUID } from "node:crypto";
import type { CivilDate } from "../../../domain/civil-date.js";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { RecurringPayment } from "../../../domain/entities/recurring-payment.js";
import type { RecurringFrequency } from "../../../domain/enums.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IRecurringPaymentRepository } from "../../../domain/repositories/recurring-payment-repository.js";
import { todayIn } from "../../business-date.js";
import { predefinedCategoriesOnly, type CategoryResolver } from "../../category-resolver.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { recurringPaymentSnapshot } from "../../event-snapshots.js";
import { lockAccounts } from "../../guards/lock-accounts.js";
import { requireOwnedAccount } from "../../require-owned-account.js";
import type { RequestContext } from "../../request-context.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { assertCapacity, withNextDueDates } from "./recurring-payment-rules.js";
import type { RecurringPaymentView } from "./recurring-payment-rules.js";
import { DEFAULT_RESOURCE_LIMITS } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";

export interface RecurringPaymentInput {
    name: string;
    amountInCents: number;
    frequency: RecurringFrequency;
    payDay: number;
    payMonth?: number | null;
    startDate?: CivilDate;
    accountId: string;
    category?: string | null;
    processingDays?: number;
}

export class CreateRecurringPayment {
    constructor(
        private readonly payments: IRecurringPaymentRepository,
        private readonly accounts: IAccountRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
        private readonly categories: CategoryResolver = predefinedCategoriesOnly,
    ) {}

    async execute(input: { context: RequestContext; payment: RecurringPaymentInput }): Promise<RecurringPaymentView> {
        const { context, payment: fields } = input;
        const zone = await this.zones.forUser(context.ownerUserId);
        return this.unitOfWork.run(async () => {
            // El bloqueo va antes del conteo: así ninguna alta concurrente lo ve viejo.
            await this.payments.lockOwner(context.ownerUserId);
            await assertCapacity(this.payments, context.ownerUserId, this.limits);
            const now = this.now();
            const today = todayIn(now, zone);
            const account = await requireOwnedAccount(this.accounts, fields.accountId, context.ownerUserId);
            // La baja de la cuenta toma esta misma fila: no puede borrarla entre esta lectura y el alta.
            await lockAccounts(this.accounts, [account.id]);
            const payment = RecurringPayment.create({
                id: randomUUID(),
                userId: context.ownerUserId,
                name: fields.name,
                amountInCents: fields.amountInCents,
                frequency: fields.frequency,
                payDay: fields.payDay,
                payMonth: fields.payMonth ?? null,
                startDate: fields.startDate ?? today,
                accountId: account.id,
                category: fields.category ?? null,
                processingDays: fields.processingDays ?? 0,
                now,
            });
            if (payment.category !== null && payment.category !== OTHER_PERSONAL_CATEGORY) {
                await this.categories.assertAssignable({ userId: context.ownerUserId }, payment.category);
            }
            await this.payments.save(payment);
            await this.domainEvents.record({
                type: DomainEventType.RECURRING_PAYMENT_CREATED,
                aggregateId: payment.id,
                groupId: null,
                context,
                after: recurringPaymentSnapshot(payment),
            });
            const [view] = await withNextDueDates(this.payments, [payment], today);
            return view;
        });
    }
}
