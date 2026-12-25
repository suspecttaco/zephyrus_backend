import { cutOffInfo } from "../../domain/card-cutoff.js";
import type { IAccountRepository } from "../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../../domain/repositories/movement-repository.js";
import { installmentsDueNextOpening } from "../installments-due.js";
import { todayIn } from "../business-date.js";
import { fixedTimeZoneResolver } from "../time-zone-resolver.js";
import type { TimeZoneResolver } from "../time-zone-resolver.js";
import { paymentInfo, type PaymentInfo } from "../payment-info.js";
import type { RequestContext } from "../request-context.js";
import { hasStatementCycle, loadStatementActivity, MAX_STATEMENT_MOVEMENTS } from "../statement-activity.js";
import { NO_STATEMENT_INFO, statementInfo, type StatementInfo } from "../statement-info.js";

export interface CardCutoff extends PaymentInfo, StatementInfo {
    accountId: string;
    name: string;
    type: string;
    cutOffDay: number;
    nextCutOffDate: string;
    daysUntilCutOff: number;
    balanceInCents: number;
    creditLimitInCents: number | null;
    availableCreditInCents: number | null;
    installmentsDueAtCutOffInCents: number;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export class ListCardCutoffs {
    constructor(
        private readonly accountRepository: IAccountRepository,
        private readonly installmentPurchaseRepository: IInstallmentPurchaseRepository,
        private readonly movementRepository: Pick<IMovementRepository, "findByAccountsInBand">,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
        private readonly maxStatementMovements: number = MAX_STATEMENT_MOVEMENTS,
    ) {}

    // Siempre las cuentas del solicitante: ni el administrador global ve las ajenas.
    async execute(input: { context: RequestContext; withinDays?: number }): Promise<CardCutoff[]> {
        const zone = await this.zones.forUser(input.context.ownerUserId);
        const today = todayIn(this.now(), zone);
        const accounts = await this.accountRepository.findByUser(input.context.ownerUserId);
        const cards = accounts.filter((account) => account.cutOffDay !== null);
        const purchases = await this.installmentPurchaseRepository.findActiveByAccounts(cards.map((card) => card.id));
        const selected = accounts.filter(
            (account) =>
                account.cutOffDay !== null &&
                (input.withinDays === undefined ||
                    cutOffInfo(account.cutOffDay, today).daysUntilCutOff <= input.withinDays),
        );
        const activity = await loadStatementActivity(
            this.movementRepository,
            selected.filter(hasStatementCycle),
            today,
            zone,
            this.maxStatementMovements,
        );
        const rows: CardCutoff[] = [];
        for (const account of selected) {
            if (account.cutOffDay === null) continue;
            const info = cutOffInfo(account.cutOffDay, today);
            rows.push({
                accountId: account.id,
                name: account.name,
                type: account.type,
                cutOffDay: account.cutOffDay,
                nextCutOffDate: info.nextCutOffDate,
                daysUntilCutOff: info.daysUntilCutOff,
                balanceInCents: account.currentBalance.amountInCents,
                creditLimitInCents: account.creditLimit ? account.creditLimit.amountInCents : null,
                availableCreditInCents: account.availableCredit ? account.availableCredit.amountInCents : null,
                installmentsDueAtCutOffInCents: installmentsDueNextOpening(
                    account,
                    purchases.filter((purchase) => purchase.accountId === account.id),
                    today,
                ),
                ...paymentInfo(account, today),
                ...(hasStatementCycle(account)
                    ? statementInfo(account, today, activity?.get(account.id))
                    : NO_STATEMENT_INFO),
            });
        }
        return rows.sort(
            (a, b) =>
                compare(a.nextCutOffDate, b.nextCutOffDate) ||
                compare(a.name, b.name) ||
                compare(a.accountId, b.accountId),
        );
    }
}
