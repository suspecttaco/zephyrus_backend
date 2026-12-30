import { OTHER_PERSONAL_CATEGORY } from "../../../domain/category-list.js";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { NotFoundError } from "../../../domain/errors.js";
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
import type { RecurringPaymentInput } from "./create-recurring-payment.js";
import { requireOwnedRecurringPayment, withNextDueDates } from "./recurring-payment-rules.js";
import type { RecurringPaymentView } from "./recurring-payment-rules.js";

export class UpdateRecurringPayment {
    constructor(
        private readonly payments: IRecurringPaymentRepository,
        private readonly accounts: IAccountRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
        private readonly categories: CategoryResolver = predefinedCategoriesOnly,
    ) {}

    async execute(input: {
        context: RequestContext;
        paymentId: string;
        payment: RecurringPaymentInput;
    }): Promise<RecurringPaymentView> {
        const { context, payment: fields } = input;
        const zone = await this.zones.forUser(context.ownerUserId);
        return this.unitOfWork.run(async () => {
            await requireOwnedRecurringPayment(this.payments, input.paymentId, context.ownerUserId);
            // Quitar una categoría toma este mismo bloqueo: no puede colarse entre la validación y el guardado.
            await this.payments.lockOwner(context.ownerUserId);
            // El pago se bloquea antes que las cuentas, igual que al confirmar, y se relee: otra edición o baja pudo
            // ganar la espera.
            const current = await this.payments.findByIdForUpdate(input.paymentId);
            if (current?.userId !== context.ownerUserId.toLowerCase()) {
                throw new NotFoundError("recurring payment not found");
            }
            const account = await requireOwnedAccount(this.accounts, fields.accountId, context.ownerUserId);
            await lockAccounts(this.accounts, [account.id]);
            const now = this.now();
            const updated = current.update(
                {
                    name: fields.name,
                    amountInCents: fields.amountInCents,
                    frequency: fields.frequency,
                    payDay: fields.payDay,
                    payMonth: fields.payMonth ?? null,
                    startDate: fields.startDate ?? current.startDate,
                    accountId: account.id,
                    category: fields.category ?? null,
                    processingDays: fields.processingDays ?? 0,
                },
                now,
            );
            const { category } = updated;
            if (category !== null && category !== current.category && category !== OTHER_PERSONAL_CATEGORY) {
                await this.categories.assertAssignable({ userId: context.ownerUserId }, category);
            }
            await this.payments.save(updated);
            await this.domainEvents.record({
                type: DomainEventType.RECURRING_PAYMENT_UPDATED,
                aggregateId: updated.id,
                groupId: null,
                context,
                before: recurringPaymentSnapshot(current),
                after: recurringPaymentSnapshot(updated),
            });
            const [view] = await withNextDueDates(this.payments, [updated], todayIn(now, zone));
            return view;
        });
    }
}
