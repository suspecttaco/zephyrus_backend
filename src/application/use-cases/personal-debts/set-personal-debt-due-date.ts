import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { PersonalDebt } from "../../../domain/entities/personal-debt.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";
import { requireUpcomingDueDate } from "../../debt-due-date.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { personalDebtSnapshot } from "../../event-snapshots.js";
import { requireOwnedDebt } from "../../personal-debt-access.js";
import type { RequestContext } from "../../request-context.js";
import { fixedTimeZoneResolver, type TimeZoneResolver } from "../../time-zone-resolver.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export class SetPersonalDebtDueDate {
    constructor(
        private readonly debts: IPersonalDebtRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    execute(input: { context: RequestContext; debtId: string; dueDate: string | null }): Promise<PersonalDebt> {
        return this.unitOfWork.run(async () => {
            const { ownerUserId } = input.context;
            const seen = await requireOwnedDebt(this.debts, input.debtId, ownerUserId);
            await this.debts.lockCreditor(ownerUserId);
            const debt = await this.debts.findByIdForUpdate(seen.id);
            if (!debt) throw new NotFoundError("debt not found");
            const at = this.now();
            const dueDate =
                input.dueDate === null
                    ? null
                    : await requireUpcomingDueDate(this.zones, ownerUserId, input.dueDate, at);
            const updated = debt.withDueDate(dueDate, at);
            await this.debts.save(updated);
            await this.domainEvents.record({
                type: DomainEventType.PERSONAL_DEBT_DUE_DATE_CHANGED,
                aggregateId: debt.id,
                groupId: null,
                context: input.context,
                before: personalDebtSnapshot(debt),
                after: personalDebtSnapshot(updated),
            });
            return updated;
        });
    }
}
