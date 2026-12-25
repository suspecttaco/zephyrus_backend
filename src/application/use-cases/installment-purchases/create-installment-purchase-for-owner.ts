import { randomUUID } from "node:crypto";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { InstallmentPurchase } from "../../../domain/entities/installment-purchase.js";
import type { Account } from "../../../domain/entities/account.js";
import { AccountType, PurchaseCycle } from "../../../domain/enums.js";
import { NotFoundError, UnprocessableEntityError } from "../../../domain/errors.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../../../domain/repositories/movement-repository.js";
import { todayIn } from "../../business-date.js";
import { chargeDueInstallments } from "../../charge-due-installments.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { installmentPurchaseSnapshot } from "../../event-snapshots.js";
import { lockAccounts } from "../../guards/lock-accounts.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";

const MISSING_ACCOUNT = "the account does not exist";

export class CreateInstallmentPurchaseForOwner {
    constructor(
        private readonly purchases: IInstallmentPurchaseRepository,
        private readonly accounts: Pick<IAccountRepository, "findById" | "findForUpdate" | "save">,
        private readonly movements: Pick<IMovementRepository, "save">,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute(input: {
        context: AuthenticatedContext;
        accountId: string;
        description: string;
        totalAmountInCents: number;
        totalInstallments: number;
        monthlyPaymentInCents: number;
    }): Promise<InstallmentPurchase> {
        const { context, ...fields } = input;
        const zone = await this.zones.forUser(context.ownerUserId);
        return this.unitOfWork.run(async () => {
            this.assertUsable(await this.accounts.findById(fields.accountId), context);

            // Misma fila que DeleteAccount bloquea antes de contar compras: o la alta o el borrado, nunca ambos.
            const account = await this.lockOwned(fields.accountId);
            this.assertUsable(account, context);

            // El día de cargo sigue al corte de la tarjeta; sin corte manda el día del alta (se ajusta en meses cortos).
            const today = todayIn(this.now(), zone);
            const purchase = InstallmentPurchase.create({
                id: randomUUID(),
                ...fields,
                schedule: {
                    chargeDay: account.cutOffDay ?? today.day,
                    today,
                    cycle: account.cutOffDay === null ? null : (account.cutOffDayPurchaseCycle ?? PurchaseCycle.NEXT),
                },
            });
            account.reserveCredit(purchase.remainingDebt);
            const created = installmentPurchaseSnapshot(purchase);
            const { movements, events } = chargeDueInstallments({ purchase, account, today, zone });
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

    private assertUsable(
        account: Account | null | undefined,
        context: AuthenticatedContext,
    ): asserts account is Account {
        if (account?.userId !== context.ownerUserId) throw new UnprocessableEntityError(MISSING_ACCOUNT);
        if (account.type !== AccountType.CREDIT) {
            throw new UnprocessableEntityError("installment purchases require a credit account");
        }
    }
}
