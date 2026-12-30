import { randomUUID } from "node:crypto";
import type { JsonObject } from "../../domain/entities/domain-event.js";
import type { InstallmentPurchase } from "../../domain/entities/installment-purchase.js";
import { Movement } from "../../domain/entities/movement.js";
import { MovementType } from "../../domain/enums.js";
import { NotFoundError } from "../../domain/errors.js";
import { Money } from "../../domain/value-objects/money.js";
import type { IInstallmentPurchaseRepository } from "../../domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../../domain/repositories/movement-repository.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import { DomainEventType } from "../../domain/domain-event-types.js";
import { lockAccounts } from "../guards/lock-accounts.js";
import { noopDomainEventRecorder } from "../domain-event-recorder.js";
import type { DomainEventRecorder } from "../domain-event-recorder.js";
import { installmentPurchaseSnapshot } from "../event-snapshots.js";
import type { RequestContext } from "../request-context.js";
import { noInstallmentDebtSync } from "../installment-debt-sync.js";
import type { InstallmentDebtSync } from "../installment-debt-sync.js";
import { directUnitOfWork } from "../unit-of-work.js";
import type { UnitOfWork } from "../unit-of-work.js";

export type AdvanceInstallmentsInput = { purchaseId: string; context?: RequestContext } & (
    { count: number; amountInCents?: undefined } | { amountInCents: number; count?: undefined }
);

export class AdvanceInstallments {
    constructor(
        private readonly installmentPurchaseRepository: IInstallmentPurchaseRepository,
        private readonly movementRepository: IMovementRepository,
        private readonly accountRepository: IAccountRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
        private readonly debtSync: InstallmentDebtSync = noInstallmentDebtSync,
    ) {}

    async execute(input: AdvanceInstallmentsInput): Promise<Movement> {
        return this.unitOfWork.run(async () => {
            const purchase = await this.installmentPurchaseRepository.findByIdForUpdate(input.purchaseId);
            if (!purchase) throw new NotFoundError("installment purchase not found");

            const account = (await lockAccounts(this.accountRepository, [purchase.accountId])).get(purchase.accountId);
            if (!account) throw new NotFoundError("account not found");

            const before = installmentPurchaseSnapshot(purchase);
            let movement: Movement;
            let payload: JsonObject;
            if (input.amountInCents === undefined) {
                purchase.assertCanAdvance(input.count);
                movement = this.newMovement(purchase, {
                    amountInCents: purchase.advanceCost(input.count).amountInCents,
                    description: `Adelanto de ${String(input.count)} ${input.count === 1 ? "mensualidad" : "mensualidades"}: ${purchase.description}`,
                });
                account.chargeReservedInstallment(movement.amount);
                purchase.advanceInstallments(input.count);
                payload = {
                    accountId: purchase.accountId,
                    count: input.count,
                    amountInCents: movement.amount.amountInCents,
                };
            } else {
                const amount = Money.fromCents(input.amountInCents);
                purchase.assertCanPrepayAmount(amount);
                movement = this.newMovement(purchase, {
                    amountInCents: amount.amountInCents,
                    description: `Adelanto por monto: ${purchase.description}`,
                });
                account.chargeReservedInstallment(movement.amount);
                const applied = purchase.prepayAmount(amount);
                payload = {
                    accountId: purchase.accountId,
                    count: applied.appliedInstallments,
                    amountInCents: amount.amountInCents,
                    partialPaidInCents: applied.partialPaidInCents,
                };
            }

            await this.movementRepository.save(movement);
            await this.accountRepository.save(account);
            await this.installmentPurchaseRepository.save(purchase);
            await this.debtSync.sync(purchase, input.context);
            await this.domainEvents.record({
                type: DomainEventType.INSTALLMENT_PURCHASE_ADVANCED,
                aggregateId: purchase.id,
                groupId: null,
                context: input.context ?? { ownerUserId: account.userId },
                payload,
                before,
                after: installmentPurchaseSnapshot(purchase),
            });

            return movement;
        });
    }

    // Lo adelantado ya estaba reservado: pasa a saldo sin tocar el crédito usado ni el límite.
    private newMovement(
        purchase: InstallmentPurchase,
        input: { amountInCents: number; description: string },
    ): Movement {
        return Movement.create({
            id: randomUUID(),
            accountId: purchase.accountId,
            type: MovementType.EXPENSE,
            amountInCents: input.amountInCents,
            category: purchase.category,
            description: input.description,
            date: this.now(),
            installmentPurchaseId: purchase.id,
        });
    }
}
