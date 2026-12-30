import type { CivilDate } from "../../../domain/civil-date.js";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { Account } from "../../../domain/entities/account.js";
import type { InstallmentPurchase } from "../../../domain/entities/installment-purchase.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../../../domain/repositories/movement-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { todayIn } from "../../business-date.js";
import { predefinedCategoriesOnly, type CategoryResolver } from "../../category-resolver.js";
import { noopDomainEventRecorder, type DomainEventRecorder } from "../../domain-event-recorder.js";
import { installmentPurchaseSnapshot } from "../../event-snapshots.js";
import { lockAccounts } from "../../guards/lock-accounts.js";
import { noInstallmentDebtSync, type InstallmentDebtSync } from "../../installment-debt-sync.js";
import { assertReactivationCategory } from "../../installment-registration.js";
import {
    planReschedule,
    statementWarnings,
    type InstallmentChanges,
    type ReschedulePlan,
    type StatementWarning,
} from "../../installment-reschedule.js";
import { assertPurchasePostingRange } from "../../posting-info.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { requireOwnedAccount } from "../../require-owned-account.js";
import { hasStatementCycle } from "../../statement-activity.js";
import { fixedTimeZoneResolver, type TimeZoneResolver } from "../../time-zone-resolver.js";
import { directUnitOfWork, type UnitOfWork } from "../../unit-of-work.js";

export interface PostingDateChange {
    purchase: InstallmentPurchase;
    changes: InstallmentChanges;
    warnings: StatementWarning[];
    balanceInFavorInCents: number;
}

interface ChangeInput {
    context: AuthenticatedContext;
    purchaseId: string;
    postedDate: CivilDate | null;
}

const NOT_FOUND = "installment purchase not found";

export class ChangeInstallmentPostingDate {
    constructor(
        private readonly purchases: IInstallmentPurchaseRepository,
        private readonly accounts: IAccountRepository,
        private readonly movements: IMovementRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
        private readonly debtSync: InstallmentDebtSync = noInstallmentDebtSync,
        private readonly users?: Pick<IUserRepository, "findByIdForQuota">,
        private readonly categories: CategoryResolver = predefinedCategoriesOnly,
    ) {}

    execute(input: ChangeInput): Promise<PostingDateChange> {
        return this.unitOfWork.run(async () => {
            const seen = await this.owned(input);
            // El mismo bloqueo que toma el archivado de una categoría, por si la compra se reactiva.
            await this.users?.findByIdForQuota(input.context.ownerUserId);
            const purchase = await this.purchases.findByIdForUpdate(seen.purchase.id);
            if (!purchase) throw new NotFoundError(NOT_FOUND);
            const account = (await lockAccounts(this.accounts, [purchase.accountId])).get(purchase.accountId);
            if (!account) throw new NotFoundError(NOT_FOUND);

            const { plan, result } = await this.plan(input, purchase, account);
            if (!plan.changed) return result;

            for (const movement of plan.removed) await this.movements.delete(movement.id);
            for (const movement of plan.saved) await this.movements.save(movement);
            await this.accounts.save(plan.account);
            await this.purchases.save(plan.purchase);
            await this.debtSync.sync(plan.purchase, { ipAddress: input.context.ipAddress ?? null });
            await this.domainEvents.record({
                type: DomainEventType.INSTALLMENT_PURCHASE_RESCHEDULED,
                aggregateId: purchase.id,
                groupId: null,
                context: input.context,
                payload: {
                    accountId: purchase.accountId,
                    moved: result.changes.moved.map((charge) => ({ ...charge })),
                    // El movimiento deshecho desaparece: su id queda solo aquí.
                    removed: result.changes.removed.map((charge, index) => ({
                        movementId: plan.removed[index]?.id ?? null,
                        ...charge,
                    })),
                    created: result.changes.created.map((charge) => ({ ...charge })),
                    warnings: result.warnings,
                    balanceInFavorInCents: result.balanceInFavorInCents,
                },
                before: installmentPurchaseSnapshot(purchase),
                after: installmentPurchaseSnapshot(plan.purchase),
            });
            for (const event of plan.events) await this.domainEvents.record(event);
            return result;
        });
    }

    async preview(input: ChangeInput): Promise<PostingDateChange> {
        const { purchase, account } = await this.owned(input);
        return (await this.plan(input, purchase, account)).result;
    }

    private async owned(input: ChangeInput): Promise<{ purchase: InstallmentPurchase; account: Account }> {
        const purchase = await this.purchases.findById(input.purchaseId);
        if (!purchase) throw new NotFoundError(NOT_FOUND);
        const account = await requireOwnedAccount(this.accounts, purchase.accountId, input.context.ownerUserId);
        return { purchase, account };
    }

    private async plan(
        input: ChangeInput,
        purchase: InstallmentPurchase,
        account: Account,
    ): Promise<{ plan: ReschedulePlan; result: PostingDateChange }> {
        const zone = await this.zones.forUser(input.context.ownerUserId);
        const today = todayIn(this.now(), zone);
        assertPurchasePostingRange(purchase.startDate, input.postedDate, zone);
        const plan = planReschedule({
            purchase,
            account,
            movements: await this.movements.findByInstallmentPurchase(purchase.id),
            postedDate: input.postedDate,
            today,
            zone,
        });
        await assertReactivationCategory(this.categories, input.context.ownerUserId, purchase, plan.purchase);
        const card = account.clone();
        const warnings = hasStatementCycle(card)
            ? await statementWarnings({ card, shifts: plan.shifts, movements: this.movements, today, zone })
            : [];
        return {
            plan,
            result: {
                purchase: plan.purchase,
                changes: plan.changes,
                warnings,
                balanceInFavorInCents: plan.account.balanceInFavor.amountInCents,
            },
        };
    }
}
