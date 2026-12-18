import { addDays, type CivilDate } from "../../../domain/civil-date.js";
import type { Account } from "../../../domain/entities/account.js";
import type { Movement } from "../../../domain/entities/movement.js";
import { MovementType } from "../../../domain/enums.js";
import { BusinessConflictError, NotFoundError } from "../../../domain/errors.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IRecurringPaymentRepository } from "../../../domain/repositories/recurring-payment-repository.js";
import { isOccurrence, nextOccurrenceOnOrAfter, compareCivil } from "../../../domain/recurring-schedule.js";
import { todayIn } from "../../business-date.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import { assertPostedDateRange, defaultPostedDate, postingInfo } from "../../posting-info.js";
import type { Posting } from "../../posting-info.js";
import type { RequestContext } from "../../request-context.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { RegisterMovement } from "../register-movement.js";
import { requireOwnedRecurringPayment } from "./recurring-payment-rules.js";

export interface RecurringPaymentConfirmation {
    movement: Movement;
    posting: Posting;
    account: Account;
}

export class ConfirmRecurringPayment {
    constructor(
        private readonly payments: IRecurringPaymentRepository,
        private readonly accounts: Pick<IAccountRepository, "findById">,
        private readonly registerMovement: RegisterMovement,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute(input: {
        context: RequestContext;
        paymentId: string;
        occurrenceDate: CivilDate;
        paidAt?: Date;
        postedDate?: CivilDate | null;
        amountInCents?: number;
        description?: string;
    }): Promise<RecurringPaymentConfirmation> {
        const { context } = input;
        const now = this.now();
        const paidAt = input.paidAt ?? now;
        const zone = await this.zones.forUser(context.ownerUserId);
        assertPostedDateRange(paidAt, input.postedDate, zone);
        const today = todayIn(now, zone);

        return this.unitOfWork.run(async () => {
            await requireOwnedRecurringPayment(this.payments, input.paymentId, context.ownerUserId);
            // El pago se bloquea antes que la cuenta (lo hace RegisterMovement): editar o borrar el pago y confirmar
            // se serializan, y una segunda confirmación de la misma ocurrencia espera aquí a la primera.
            const payment = await this.payments.findByIdForUpdate(input.paymentId);
            if (payment?.userId !== context.ownerUserId.toLowerCase()) {
                throw new NotFoundError("recurring payment not found");
            }

            if (!isOccurrence(payment.schedule, input.occurrenceDate)) {
                throw new BusinessConflictError("the date is not an occurrence of the recurring payment");
            }
            if (compareCivil(input.occurrenceDate, nextOccurrenceOnOrAfter(payment.schedule, today)) > 0) {
                throw new BusinessConflictError("only occurrences up to the next due date can be confirmed");
            }
            const already = await this.payments.findConfirmedOccurrences(
                [payment.id],
                input.occurrenceDate,
                addDays(input.occurrenceDate, 1),
            );
            if (already.length > 0) {
                throw new BusinessConflictError("the occurrence is already confirmed");
            }

            const postedDate =
                input.postedDate === undefined
                    ? defaultPostedDate(paidAt, payment.processingDays, zone)
                    : input.postedDate;
            const movement = await this.registerMovement.execute({
                accountId: payment.accountId,
                type: MovementType.EXPENSE,
                amountInCents: input.amountInCents ?? payment.amount.amountInCents,
                ...(payment.category === null ? {} : { category: payment.category }),
                description: input.description ?? payment.name,
                date: paidAt,
                postedDate,
                recurring: { paymentId: payment.id, occurrenceDate: input.occurrenceDate },
                context,
            });
            const account = await this.accounts.findById(movement.accountId);
            if (!account) throw new NotFoundError("account not found");
            return { movement, posting: postingInfo(movement, account, today, zone), account };
        });
    }
}
