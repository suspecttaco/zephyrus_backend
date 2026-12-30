import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { InstallmentPurchase } from "../../../domain/entities/installment-purchase.js";
import type { Account } from "../../../domain/entities/account.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../../../domain/repositories/movement-repository.js";
import type { CivilDate } from "../../../domain/civil-date.js";
import { assertPurchaseCategory, assertUsableCard, registerPurchase } from "../../installment-registration.js";
import { predefinedCategoriesOnly, type CategoryResolver } from "../../category-resolver.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { lockAccounts } from "../../guards/lock-accounts.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { countActivePurchases } from "../../resource-usage.js";

export class CreateInstallmentPurchaseForOwner {
    constructor(
        private readonly purchases: IInstallmentPurchaseRepository,
        private readonly accounts: Pick<IAccountRepository, "findById" | "findByUser" | "findForUpdate" | "save">,
        private readonly movements: Pick<IMovementRepository, "save">,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
        private readonly users?: Pick<IUserRepository, "findByIdForQuota">,
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
        private readonly categories: CategoryResolver = predefinedCategoriesOnly,
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        accountId: string;
        description: string;
        totalAmountInCents: number;
        totalInstallments: number;
        monthlyPaymentInCents: number;
        category?: string | null;
        postedDate?: CivilDate | null;
    }): Promise<InstallmentPurchase> {
        const { context, ...fields } = input;
        const zone = await this.zones.forUser(context.ownerUserId);
        return this.unitOfWork.run(async () => {
            assertUsableCard(await this.accounts.findById(fields.accountId), context.ownerUserId);

            // Usuario antes que cuentas, el mismo orden que el borrado de la cuenta.
            await this.users?.findByIdForQuota(context.ownerUserId);
            const active = await countActivePurchases(this.accounts, this.purchases, context.ownerUserId);
            assertWithinLimit("installment_purchases", active, this.limits);

            // Misma fila que DeleteAccount bloquea antes de contar compras: o la alta o el borrado, nunca ambos.
            const account = await this.lockOwned(fields.accountId);
            assertUsableCard(account, context.ownerUserId);
            // Bajo el bloqueo del usuario, el mismo que toma el archivado de una categoría.
            await assertPurchaseCategory(this.categories, context.ownerUserId, fields.category);

            const { purchase, created, movements, events } = registerPurchase({
                account,
                fields,
                now: this.now(),
                zone,
            });
            await this.accounts.save(account);
            await this.purchases.save(purchase);
            for (const movement of movements) await this.movements.save(movement);
            await this.domainEvents.record({
                type: DomainEventType.INSTALLMENT_PURCHASE_CREATED,
                aggregateId: purchase.id,
                groupId: null,
                context,
                payload: { accountId: purchase.accountId },
                after: created,
            });
            for (const event of events) await this.domainEvents.record(event);
            return purchase;
        });
    }

    // Una cuenta borrada entre la lectura y el bloqueo responde igual que una inexistente, nunca 404 ni 5xx.
    private async lockOwned(accountId: string): Promise<Account | undefined> {
        try {
            return (await lockAccounts(this.accounts, [accountId])).get(accountId);
        } catch (error) {
            if (error instanceof NotFoundError) return undefined;
            throw error;
        }
    }
}
