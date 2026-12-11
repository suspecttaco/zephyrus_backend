import { DomainEventType } from "../../../domain/domain-event-types.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { IRecurringPaymentRepository } from "../../../domain/repositories/recurring-payment-repository.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { recurringPaymentSnapshot } from "../../event-snapshots.js";
import type { RequestContext } from "../../request-context.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { requireOwnedRecurringPayment } from "./recurring-payment-rules.js";

export class DeleteRecurringPayment {
    constructor(
        private readonly payments: IRecurringPaymentRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    async execute(input: { context: RequestContext; paymentId: string }): Promise<void> {
        const { context } = input;
        return this.unitOfWork.run(async () => {
            await requireOwnedRecurringPayment(this.payments, input.paymentId, context.ownerUserId);
            // Bloquear el pago serializa la baja con una confirmación en curso; la baja desvincula sus movimientos.
            const payment = await this.payments.findByIdForUpdate(input.paymentId);
            if (payment?.userId !== context.ownerUserId.toLowerCase()) {
                throw new NotFoundError("recurring payment not found");
            }
            await this.payments.delete(payment.id);
            await this.domainEvents.record({
                type: DomainEventType.RECURRING_PAYMENT_DELETED,
                aggregateId: payment.id,
                groupId: null,
                context,
                before: recurringPaymentSnapshot(payment),
            });
        });
    }
}
