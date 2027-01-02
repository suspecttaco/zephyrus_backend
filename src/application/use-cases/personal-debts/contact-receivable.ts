import type { CivilDate } from "../../../domain/civil-date.js";
import { inCollectionOrder, isOverdue } from "../../../domain/debt-allocation.js";
import type { AllocationCandidate } from "../../../domain/debt-allocation.js";
import type { Contact } from "../../../domain/entities/contact.js";
import type { PersonalDebt } from "../../../domain/entities/personal-debt.js";
import { NotFoundError } from "../../../domain/errors.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";
import type { IPersonalDebtRepository } from "../../../domain/repositories/personal-debt-repository.js";
import { todayIn } from "../../business-date.js";
import type { RequestContext } from "../../request-context.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import { MAX_DEBTS_PER_BULK_COLLECTION, fingerprintOf } from "./debt-rules.js";

export function snapshotOf(debts: readonly PersonalDebt[]): string {
    return fingerprintOf(
        [...debts]
            .sort((a, b) => (a.id < b.id ? -1 : 1))
            .map((debt) => [debt.id, debt.remainingInCents, debt.dueNowInCents, debt.creditorAccountId]),
    );
}

export function candidateOf(debt: PersonalDebt): AllocationCandidate {
    return {
        debtId: debt.id,
        date: debt.date,
        dueDate: debt.dueDate,
        remainingInCents: debt.remainingInCents,
        dueNowInCents: debt.dueNowInCents,
    };
}

export async function requireOwnedContact(
    contacts: Pick<IContactRepository, "findById">,
    contactId: string,
    ownerUserId: string,
): Promise<Contact> {
    const contact = await contacts.findById(contactId);
    if (contact?.ownerUserId !== ownerUserId.toLowerCase()) throw new NotFoundError("contact not found");
    return contact;
}

interface Totals {
    remainingInCents: number;
    dueNowInCents: number;
    count: number;
    snapshot: string;
}

export interface ReceivableDebt extends AllocationCandidate {
    accountId: string;
    concept: string;
    overdue: boolean;
}

export interface ContactReceivable extends Totals {
    contactId: string;
    contactName: string;
    maxDebtsPerCollection: number;
    byAccount: (Totals & { accountId: string; accountName: string })[];
    debts: ReceivableDebt[];
}

function totalsOf(debts: readonly PersonalDebt[]): Totals {
    return {
        remainingInCents: debts.reduce((sum, debt) => sum + debt.remainingInCents, 0),
        dueNowInCents: debts.reduce((sum, debt) => sum + debt.dueNowInCents, 0),
        count: debts.length,
        snapshot: snapshotOf(debts),
    };
}

function receivableDebts(debts: readonly PersonalDebt[], today: CivilDate): ReceivableDebt[] {
    const rows = debts.map((debt) => ({
        ...candidateOf(debt),
        accountId: debt.creditorAccountId,
        concept: debt.concept,
        overdue: isOverdue(debt.dueDate, today),
    }));
    return inCollectionOrder(rows, today);
}

export class GetContactReceivable {
    constructor(
        private readonly debts: IPersonalDebtRepository,
        private readonly contacts: IContactRepository,
        private readonly accounts: IAccountRepository,
        private readonly now: () => Date = () => new Date(),
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute(input: { context: RequestContext; contactId: string }): Promise<ContactReceivable> {
        const { ownerUserId } = input.context;
        const contact = await requireOwnedContact(this.contacts, input.contactId, ownerUserId);
        const own = (await this.debts.findActiveByCreditor(ownerUserId)).filter(
            (debt) => debt.contactId === contact.id,
        );
        const today = todayIn(this.now(), await this.zones.forUser(ownerUserId));

        const perAccount = new Map<string, PersonalDebt[]>();
        for (const debt of own) {
            perAccount.set(debt.creditorAccountId, [...(perAccount.get(debt.creditorAccountId) ?? []), debt]);
        }
        const byAccount = await Promise.all(
            [...perAccount].map(async ([accountId, debts]) => ({
                accountId,
                accountName: (await this.accounts.findById(accountId))?.name ?? "",
                ...totalsOf(debts),
            })),
        );
        byAccount.sort(
            (a, b) =>
                b.remainingInCents - a.remainingInCents ||
                (a.accountName < b.accountName ? -1 : a.accountName > b.accountName ? 1 : 0) ||
                (a.accountId < b.accountId ? -1 : 1),
        );

        return {
            contactId: contact.id,
            contactName: contact.name,
            ...totalsOf(own),
            maxDebtsPerCollection: MAX_DEBTS_PER_BULK_COLLECTION,
            byAccount,
            debts: receivableDebts(own, today),
        };
    }
}
