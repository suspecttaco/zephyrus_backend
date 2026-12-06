import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { PersonalDebt } from "../../../domain/entities/personal-debt.js";
import { PersonalDebtCancelReason } from "../../../domain/enums.js";
import { BusinessConflictError, CashLoanNotCancellableError, NotFoundError } from "../../../domain/errors.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { personalDebtSnapshot } from "../../event-snapshots.js";
import { requireOwnedDebt } from "../../personal-debt-access.js";
import type { RequestContext } from "../../request-context.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export class CancelPersonalDebt {
    constructor(
        private readonly debts: IPersonalDebtRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
    ) {}

    execute(input: { context: RequestContext; debtId: string }): Promise<PersonalDebt> {
        return this.unitOfWork.run(async () => {
            const seen = await requireOwnedDebt(this.debts, input.debtId, input.context.ownerUserId);
            if (seen.isCashLoan) {
                throw new CashLoanNotCancellableError("a cash loan cannot be cancelled; collect it instead");
            }
            // Releída bajo bloqueo: un cobro simultáneo pudo ganar la espera y entonces ya no se puede anular.
            const debt = await this.debts.findByIdForUpdate(seen.id);
            if (!debt) throw new NotFoundError("debt not found");
            if (debt.collectedInCents > 0 && debt.isActive) {
                throw new BusinessConflictError("a debt with collections cannot be cancelled");
            }
            const cancelled = debt.cancel(PersonalDebtCancelReason.CREDITOR, this.now());
            await this.debts.save(cancelled);
            await this.domainEvents.record({
                type: DomainEventType.PERSONAL_DEBT_CANCELLED,
                aggregateId: debt.id,
                groupId: null,
                context: input.context,
                before: personalDebtSnapshot(debt),
                after: personalDebtSnapshot(cancelled),
            });
            return cancelled;
        });
    }
}
