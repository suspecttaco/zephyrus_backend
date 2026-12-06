import type { DebtCollection } from "../../../domain/entities/debt-collection.js";
import type { PersonalDebt } from "../../../domain/entities/personal-debt.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";
import type { IDebtCollectionRepository } from "../../../domain/repositories/debt-collection-repository.js";
import type { IMovementRepository } from "../../../domain/repositories/movement-repository.js";
import type { Page } from "../../../domain/repositories/pagination.js";
import type {
    IPersonalDebtRepository,
    PersonalDebtSearchQuery,
} from "../../../domain/repositories/personal-debt-repository.js";
import { NotFoundError } from "../../../domain/errors.js";
import { requireOwnedAccount } from "../../require-owned-account.js";
import { requireOwnedDebt } from "../../personal-debt-access.js";
import type { RequestContext } from "../../request-context.js";
import { PersonalDebtViewBuilder } from "./personal-debt-views.js";
import type { PersonalDebtView } from "./personal-debt-views.js";

export class GetPersonalDebt {
    private readonly views: PersonalDebtViewBuilder;

    constructor(
        private readonly debts: IPersonalDebtRepository,
        contacts: IContactRepository,
        accounts: IAccountRepository,
    ) {
        this.views = new PersonalDebtViewBuilder(contacts, accounts);
    }

    async execute(input: { context: RequestContext; debtId: string }): Promise<PersonalDebtView> {
        return this.views.buildOne(await requireOwnedDebt(this.debts, input.debtId, input.context.ownerUserId));
    }
}

export class ListPersonalDebts {
    private readonly views: PersonalDebtViewBuilder;

    constructor(
        private readonly debts: IPersonalDebtRepository,
        private readonly contacts: IContactRepository,
        private readonly accounts: IAccountRepository,
    ) {
        this.views = new PersonalDebtViewBuilder(contacts, accounts);
    }

    async execute(input: {
        context: RequestContext;
        query: Omit<PersonalDebtSearchQuery, "creditorUserId">;
    }): Promise<Page<PersonalDebtView>> {
        const { contactId, accountId } = input.query;
        // Un filtro con un id ajeno o inexistente responde 404 igual que en los demás listados personales.
        if (contactId !== undefined) {
            const contact = await this.contacts.findById(contactId);
            if (contact?.ownerUserId !== input.context.ownerUserId) throw new NotFoundError("contact not found");
        }
        if (accountId !== undefined) await requireOwnedAccount(this.accounts, accountId, input.context.ownerUserId);
        const page = await this.debts.search({ ...input.query, creditorUserId: input.context.ownerUserId });
        return { items: await this.views.build(page.items), total: page.total };
    }
}

export interface DebtCollectionView {
    collection: DebtCollection;
    movementId: string | null;
}

export class ListDebtCollections {
    constructor(
        private readonly debts: IPersonalDebtRepository,
        private readonly collections: IDebtCollectionRepository,
        private readonly movements: IMovementRepository,
    ) {}

    async execute(input: {
        context: RequestContext;
        debtId: string;
        page: number;
        limit: number;
    }): Promise<Page<DebtCollectionView>> {
        const debt = await requireOwnedDebt(this.debts, input.debtId, input.context.ownerUserId);
        const page = await this.collections.search({ debtId: debt.id, page: input.page, limit: input.limit });
        const movementIds = await this.movements.findIdsByCollectionIds(page.items.map((item) => item.id));
        return {
            items: page.items.map((collection) => ({ collection, movementId: movementIds.get(collection.id) ?? null })),
            total: page.total,
        };
    }
}

export const MAX_SUMMARY_CONCEPTS = 50;

export interface DebtSummary {
    totalRemainingInCents: number;
    dueNowInCents: number;
    count: number;
    byContact: {
        contactId: string;
        contactName: string;
        remainingInCents: number;
        dueNowInCents: number;
        count: number;
        byAccount: { accountId: string; accountName: string; remainingInCents: number }[];
        concepts: { debtId: string; concept: string; remainingInCents: number }[];
        conceptsTruncated?: true;
    }[];
}

function byNameThenId(a: { name: string; id: string }, b: { name: string; id: string }): number {
    return a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function summarizeDebts(
    debts: readonly PersonalDebt[],
    contactName: (id: string) => string,
    accountName: (id: string) => string,
): DebtSummary {
    const groups = new Map<string, PersonalDebt[]>();
    for (const debt of debts) groups.set(debt.contactId, [...(groups.get(debt.contactId) ?? []), debt]);
    const byContact = [...groups].map(([contactId, own]) => {
        const perAccount = new Map<string, number>();
        for (const debt of own) {
            perAccount.set(
                debt.creditorAccountId,
                (perAccount.get(debt.creditorAccountId) ?? 0) + debt.remainingInCents,
            );
        }
        const concepts = own
            .map((debt) => ({ debtId: debt.id, concept: debt.concept, remainingInCents: debt.remainingInCents }))
            .sort((a, b) => b.remainingInCents - a.remainingInCents || (a.debtId < b.debtId ? -1 : 1));
        return {
            contactId,
            contactName: contactName(contactId),
            remainingInCents: own.reduce((sum, debt) => sum + debt.remainingInCents, 0),
            dueNowInCents: own.reduce((sum, debt) => sum + debt.dueNowInCents, 0),
            count: own.length,
            byAccount: [...perAccount]
                .map(([accountId, remainingInCents]) => ({
                    accountId,
                    accountName: accountName(accountId),
                    remainingInCents,
                }))
                .sort(
                    (a, b) =>
                        b.remainingInCents - a.remainingInCents ||
                        byNameThenId(
                            { name: a.accountName, id: a.accountId },
                            { name: b.accountName, id: b.accountId },
                        ),
                ),
            concepts: concepts.slice(0, MAX_SUMMARY_CONCEPTS),
            ...(concepts.length > MAX_SUMMARY_CONCEPTS && { conceptsTruncated: true as const }),
        };
    });
    byContact.sort(
        (a, b) =>
            b.remainingInCents - a.remainingInCents ||
            byNameThenId({ name: a.contactName, id: a.contactId }, { name: b.contactName, id: b.contactId }),
    );
    return {
        totalRemainingInCents: byContact.reduce((sum, row) => sum + row.remainingInCents, 0),
        dueNowInCents: byContact.reduce((sum, row) => sum + row.dueNowInCents, 0),
        count: debts.length,
        byContact,
    };
}

export class GetDebtSummary {
    constructor(
        private readonly debts: IPersonalDebtRepository,
        private readonly contacts: IContactRepository,
        private readonly accounts: IAccountRepository,
    ) {}

    async execute(input: { context: RequestContext }): Promise<DebtSummary> {
        const active = await this.debts.findActiveByCreditor(input.context.ownerUserId);
        const contactNames = new Map<string, string>();
        const accountNames = new Map<string, string>();
        for (const debt of active) {
            if (!contactNames.has(debt.contactId)) {
                contactNames.set(debt.contactId, (await this.contacts.findById(debt.contactId))?.name ?? "");
            }
            if (!accountNames.has(debt.creditorAccountId)) {
                accountNames.set(
                    debt.creditorAccountId,
                    (await this.accounts.findById(debt.creditorAccountId))?.name ?? "",
                );
            }
        }
        return summarizeDebts(
            active,
            (id) => contactNames.get(id) ?? "",
            (id) => accountNames.get(id) ?? "",
        );
    }
}
