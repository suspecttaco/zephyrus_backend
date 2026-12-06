import { randomUUID } from "node:crypto";
import type { InstallmentPurchase } from "../../domain/entities/installment-purchase.js";
import { Movement } from "../../domain/entities/movement.js";
import { MovementType } from "../../domain/enums.js";
import { BusinessConflictError, NotFoundError } from "../../domain/errors.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import type { IMovementRepository } from "../../domain/repositories/movement-repository.js";
import type { IInstallmentPurchaseRepository } from "../../domain/repositories/installment-purchase-repository.js";
import { DomainEventType } from "../../domain/domain-event-types.js";
import { requireOwnedAccount } from "../require-owned-account.js";
import { lockAccounts } from "../guards/lock-accounts.js";
import { noopDomainEventRecorder } from "../domain-event-recorder.js";
import type { DomainEventRecorder } from "../domain-event-recorder.js";
import { installmentPurchaseSnapshot } from "../event-snapshots.js";
import type { RequestContext } from "../request-context.js";
import { noInstallmentDebtSync } from "../installment-debt-sync.js";
import type { InstallmentDebtSync } from "../installment-debt-sync.js";
import { directUnitOfWork } from "../unit-of-work.js";
import type { UnitOfWork } from "../unit-of-work.js";

export class CancelInstallmentPurchase {
    constructor(
        private readonly installmentPurchaseRepository: IInstallmentPurchaseRepository,
        private readonly movementRepository: IMovementRepository,
        private readonly accountRepository: IAccountRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
        private readonly debtSync: InstallmentDebtSync = noInstallmentDebtSync,
    ) {}

    async execute(input: { purchaseId: string; context: RequestContext }): Promise<InstallmentPurchase> {
        return this.unitOfWork.run(async () => {
            const seen = await this.installmentPurchaseRepository.findById(input.purchaseId);
            if (!seen) {
                throw new NotFoundError("installment purchase not found");
            }
            await requireOwnedAccount(this.accountRepository, seen.accountId, input.context.ownerUserId);

            // Solo el dueño llega a bloquear; el orden es compra y después cuenta.
            const purchase = await this.installmentPurchaseRepository.findByIdForUpdate(seen.id);
            if (!purchase) {
                throw new NotFoundError("installment purchase not found");
            }
            const account = (await lockAccounts(this.accountRepository, [purchase.accountId])).get(purchase.accountId);
            if (!account) {
                throw new NotFoundError("account not found");
            }

            if (!purchase.isActive) {
                throw new BusinessConflictError("purchase is already cancelled");
            }

            // Copias de trabajo: nada se almacena hasta la confirmación conjunta.
            const workingPurchase = purchase.clone();
            const workingAccount = account.clone();

            // La reserva debe cubrir lo que falta; si no, los datos están corruptos y no se silencia con un 4xx.
            if (purchase.remainingDebt.isGreaterThan(workingAccount.installmentReserved)) {
                throw new Error("the card reserve is lower than the remaining installments");
            }
            if (!purchase.remainingDebt.isZero()) workingAccount.releaseReserve(purchase.remainingDebt);

            // Reembolso tipo estado de cuenta: lo ya cargado se abona sin borrar ni editar los cargos.
            const chargedInCents =
                purchase.monthlyPayment.multiply(purchase.paidInstallments + purchase.advancedInstallments)
                    .amountInCents + purchase.partialPaidInCents;
            let refund: Movement | null = null;
            if (chargedInCents > 0) {
                refund = Movement.create({
                    id: randomUUID(),
                    accountId: purchase.accountId,
                    type: MovementType.INCOME,
                    amountInCents: chargedInCents,
                    description: `Reembolso: ${purchase.description}`,
                    date: this.now(),
                    installmentPurchaseId: purchase.id,
                });
                workingAccount.refund(refund.amount);
                await this.movementRepository.save(refund);
            }

            workingPurchase.cancel();

            await this.accountRepository.save(workingAccount);
            await this.installmentPurchaseRepository.save(workingPurchase);
            await this.debtSync.sync(workingPurchase, input.context);
            await this.domainEvents.record({
                type: DomainEventType.INSTALLMENT_PURCHASE_CANCELLED,
                aggregateId: purchase.id,
                groupId: null,
                context: input.context,
                payload: { accountId: purchase.accountId, refundedInCents: refund?.amount.amountInCents ?? 0 },
                before: installmentPurchaseSnapshot(purchase),
                after: installmentPurchaseSnapshot(workingPurchase),
            });

            return workingPurchase;
        });
    }
}
