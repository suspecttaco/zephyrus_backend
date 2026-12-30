import { civilToIso } from "../../../domain/civil-date.js";
import type { InstallmentPurchaseStatus } from "../../../domain/entities/installment-purchase.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IMovementRepository } from "../../../domain/repositories/movement-repository.js";
import { todayIn } from "../../business-date.js";
import {
    assertPurchaseCategory,
    assertUsableCard,
    registerPurchase,
    type InstallmentPurchaseFields,
} from "../../installment-registration.js";
import { predefinedCategoriesOnly, type CategoryResolver } from "../../category-resolver.js";
import { statementWarnings, type InstallmentChanges, type StatementWarning } from "../../installment-reschedule.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { hasStatementCycle } from "../../statement-activity.js";
import { cycleOfMovement } from "../../statement-cycle.js";
import { fixedTimeZoneResolver, type TimeZoneResolver } from "../../time-zone-resolver.js";

export interface InstallmentPurchasePreview {
    paidInstallments: number;
    status: InstallmentPurchaseStatus;
    nextChargeDate: string | null;
    changes: InstallmentChanges;
    warnings: StatementWarning[];
    balanceInFavorInCents: number;
}

export class PreviewInstallmentPurchase {
    constructor(
        private readonly accounts: Pick<IAccountRepository, "findById">,
        private readonly movements: Pick<IMovementRepository, "findByAccountsInBand">,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
        private readonly categories: CategoryResolver = predefinedCategoriesOnly,
    ) {}

    async execute(
        input: { context: AuthenticatedContext } & InstallmentPurchaseFields,
    ): Promise<InstallmentPurchasePreview> {
        const { context, ...fields } = input;
        const zone = await this.zones.forUser(context.ownerUserId);
        const found = await this.accounts.findById(fields.accountId);
        assertUsableCard(found, context.ownerUserId);
        await assertPurchaseCategory(this.categories, context.ownerUserId, fields.category);
        const account = found.clone();
        const now = this.now();
        const { purchase, movements } = registerPurchase({ account, fields, now, zone });
        const card = found.clone();
        const warnings = hasStatementCycle(card)
            ? await statementWarnings({
                  card,
                  shifts: movements.map((movement) => ({
                      before: null,
                      after: cycleOfMovement(card, movement, zone),
                  })),
                  movements: this.movements,
                  today: todayIn(now, zone),
                  zone,
              })
            : [];
        return {
            paidInstallments: purchase.paidInstallments,
            status: purchase.status,
            nextChargeDate: purchase.nextChargeDate === null ? null : civilToIso(purchase.nextChargeDate),
            changes: {
                moved: [],
                removed: [],
                created: movements.map((movement) => ({
                    installmentNumber: movement.installmentNumber ?? 0,
                    amountInCents: movement.amount.amountInCents,
                    date: civilToIso(todayIn(movement.date, zone)),
                })),
            },
            warnings,
            balanceInFavorInCents: account.balanceInFavor.amountInCents,
        };
    }
}
