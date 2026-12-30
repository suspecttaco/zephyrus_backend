import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { Account } from "../../../domain/entities/account.js";
import type { InstallmentPurchase } from "../../../domain/entities/installment-purchase.js";
import type { PersonalDebt } from "../../../domain/entities/personal-debt.js";
import { InstallmentEditConflictError, NotFoundError } from "../../../domain/errors.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../../../domain/repositories/movement-repository.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { todayIn } from "../../business-date.js";
import type { CategoryResolver } from "../../category-resolver.js";
import { noopDomainEventRecorder, type DomainEventRecorder } from "../../domain-event-recorder.js";
import { installmentPurchaseSnapshot, personalDebtSnapshot } from "../../event-snapshots.js";
import { lockAccounts } from "../../guards/lock-accounts.js";
import {
    planInstallmentEdit,
    type DebtRestatement,
    type InstallmentEditChanges,
    type InstallmentEditPlan,
    type InstallmentEditRequest,
} from "../../installment-edit.js";
import { assertPurchaseCategory, assertReactivationCategory } from "../../installment-registration.js";
import { statementWarnings, type StatementWarning } from "../../installment-reschedule.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { requireOwnedAccount } from "../../require-owned-account.js";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit, type ResourceLimits } from "../../resource-limits.js";
import { countActivePurchases } from "../../resource-usage.js";
import { hasStatementCycle } from "../../statement-activity.js";
import { fixedTimeZoneResolver, type TimeZoneResolver } from "../../time-zone-resolver.js";
import { directUnitOfWork, type UnitOfWork } from "../../unit-of-work.js";

export interface InstallmentEditResult {
    purchase: InstallmentPurchase;
    changes: InstallmentEditChanges;
    debts: {
        debtId: string;
        contactId: string;
        concept: string;
        status: string;
        collectedInCents: number;
        fromInCents: number;
        toInCents: number;
    }[];
    debtExcessInCents: number;
    cardDebtChangeInCents: number;
    availableCreditInCents: number | null;
    balanceInFavorInCents: number;
    warnings: StatementWarning[];
}

export interface EditInstallmentPurchaseInput extends InstallmentEditRequest {
    context: AuthenticatedContext;
    purchaseId: string;
}

const NOT_FOUND = "installment purchase not found";

const touchesAmounts = (input: InstallmentEditRequest): boolean =>
    input.totalAmountInCents !== undefined || input.totalInstallments !== undefined || input.debtAmounts !== undefined;

export class EditInstallmentPurchase {
    constructor(
        private readonly purchases: IInstallmentPurchaseRepository,
        private readonly accounts: IAccountRepository,
        private readonly movements: IMovementRepository,
        private readonly debts: IPersonalDebtRepository,
        private readonly categories: CategoryResolver,
        private readonly users: Pick<IUserRepository, "findByIdForQuota">,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
    ) {}

    async execute(input: EditInstallmentPurchaseInput): Promise<InstallmentEditResult> {
        const zone = await this.zones.forUser(input.context.ownerUserId);
        return this.unitOfWork.run(async () => {
            const seen = await this.owned(input);
            // Usuario, compra, cuenta y deudas, en ese orden: el archivado de una categoría, el tope de compras
            // activas y el borrado de la cuenta también empiezan por el usuario.
            if (input.category !== undefined || touchesAmounts(input)) {
                await this.users.findByIdForQuota(input.context.ownerUserId);
            }
            const purchase = await this.purchases.findByIdForUpdate(seen.purchase.id);
            if (!purchase) throw new NotFoundError(NOT_FOUND);
            const account = (await lockAccounts(this.accounts, [purchase.accountId])).get(purchase.accountId);
            if (!account) throw new NotFoundError(NOT_FOUND);

            const debts = touchesAmounts(input) ? await this.debts.findByPurchaseForUpdate(purchase.id) : [];
            const { plan, result } = await this.plan(input, { purchase, account, debts, zone });
            if (!plan.changed) return result;
            if (plan.debtExcessInCents > 0) throw new InstallmentEditConflictError("debts_exceed_total");

            for (const movement of plan.removed) await this.movements.delete(movement.id);
            for (const movement of plan.saved) await this.movements.save(movement);
            if (plan.amountsChanged) await this.accounts.save(plan.account);
            await this.purchases.save(plan.purchase);
            await this.domainEvents.record({
                type: DomainEventType.INSTALLMENT_PURCHASE_UPDATED,
                aggregateId: purchase.id,
                groupId: null,
                context: input.context,
                payload: {
                    accountId: purchase.accountId,
                    adjusted: result.changes.adjusted.map((charge) => ({ ...charge })),
                    // El movimiento eliminado desaparece: su id queda solo aquí.
                    removed: result.changes.removed.map((charge, index) => ({
                        movementId: plan.removed[index]?.id ?? null,
                        ...charge,
                    })),
                    created: result.changes.created.map((charge) => ({ ...charge })),
                    warnings: result.warnings,
                },
                before: installmentPurchaseSnapshot(purchase),
                after: installmentPurchaseSnapshot(plan.purchase),
            });
            for (const event of plan.events) await this.domainEvents.record(event);
            for (const debt of plan.debts) await this.saveDebt(debt, input.context);
            return result;
        });
    }

    async preview(input: EditInstallmentPurchaseInput): Promise<InstallmentEditResult> {
        const zone = await this.zones.forUser(input.context.ownerUserId);
        const { purchase, account } = await this.owned(input);
        const debts = touchesAmounts(input) ? await this.debts.findByPurchase(purchase.id) : [];
        return (await this.plan(input, { purchase, account, debts, zone })).result;
    }

    private async saveDebt({ before, after }: DebtRestatement, origin: AuthenticatedContext): Promise<void> {
        if (before === after) return;
        await this.debts.save(after);
        const event = {
            aggregateId: after.id,
            groupId: null,
            context: { ownerUserId: after.creditorUserId, ipAddress: origin.ipAddress ?? null },
        };
        await this.domainEvents.record({
            ...event,
            type: DomainEventType.PERSONAL_DEBT_INSTALLMENTS_SYNCED,
            payload: {
                chargedInstallments: after.chargedInstallments,
                advancedInstallments: after.advancedInstallments,
                installmentCount: after.installmentCount,
                amountInCents: after.amountInCents,
            },
            before: personalDebtSnapshot(before),
            after: personalDebtSnapshot(after),
        });
        if (before.isActive && !after.isActive) {
            await this.domainEvents.record({
                ...event,
                type: DomainEventType.PERSONAL_DEBT_SETTLED,
                after: personalDebtSnapshot(after),
            });
        }
    }

    private async owned(
        input: EditInstallmentPurchaseInput,
    ): Promise<{ purchase: InstallmentPurchase; account: Account }> {
        const purchase = await this.purchases.findById(input.purchaseId);
        if (!purchase) throw new NotFoundError(NOT_FOUND);
        const account = await requireOwnedAccount(this.accounts, purchase.accountId, input.context.ownerUserId);
        return { purchase, account };
    }

    private async plan(
        input: EditInstallmentPurchaseInput,
        state: { purchase: InstallmentPurchase; account: Account; debts: readonly PersonalDebt[]; zone: string },
    ): Promise<{ plan: InstallmentEditPlan; result: InstallmentEditResult }> {
        const { purchase, account, debts, zone } = state;
        const owner = input.context.ownerUserId;
        // Repetir la categoría actual no se revalida: puede haberse archivado después.
        if (input.category !== undefined && input.category !== purchase.category) {
            await assertPurchaseCategory(this.categories, owner, input.category);
        }
        const now = this.now();
        const plan = planInstallmentEdit({
            purchase,
            account,
            movements: await this.movements.findByInstallmentPurchase(purchase.id),
            debts,
            request: input,
            now,
            zone,
        });
        await assertReactivationCategory(this.categories, owner, purchase, plan.purchase);
        if (purchase.status === "SETTLED" && plan.purchase.status === "ACTIVE") {
            const active = await countActivePurchases(this.accounts, this.purchases, owner);
            assertWithinLimit("installment_purchases", active, this.limits);
        }
        const card = account.clone();
        const warnings = hasStatementCycle(card)
            ? await statementWarnings({
                  card,
                  shifts: plan.shifts,
                  movements: this.movements,
                  today: todayIn(now, zone),
                  zone,
              })
            : [];
        return {
            plan,
            result: {
                purchase: plan.purchase,
                changes: plan.changes,
                debts: plan.debts.map(({ before, after }) => ({
                    debtId: after.id,
                    contactId: after.contactId,
                    concept: after.concept,
                    status: after.status,
                    collectedInCents: after.collectedInCents,
                    fromInCents: before.amountInCents,
                    toInCents: after.amountInCents,
                })),
                debtExcessInCents: plan.debtExcessInCents,
                cardDebtChangeInCents: plan.cardDebtChangeInCents,
                availableCreditInCents: plan.account.availableCredit?.amountInCents ?? null,
                balanceInFavorInCents: plan.account.balanceInFavor.amountInCents,
                warnings,
            },
        };
    }
}
