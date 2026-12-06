import type { PersonalDebt } from "../../../domain/entities/personal-debt.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";

export interface PersonalDebtView {
    debt: PersonalDebt;
    contactName: string;
    accountName: string;
}

// Un nombre por id distinto, no por fila: una página repite pocos contactos y cuentas.
export class PersonalDebtViewBuilder {
    constructor(
        private readonly contacts: Pick<IContactRepository, "findById">,
        private readonly accounts: Pick<IAccountRepository, "findById">,
    ) {}

    async build(debts: readonly PersonalDebt[]): Promise<PersonalDebtView[]> {
        const contactNames = await this.names(
            debts.map((debt) => debt.contactId),
            async (id) => (await this.contacts.findById(id))?.name,
        );
        const accountNames = await this.names(
            debts.map((debt) => debt.creditorAccountId),
            async (id) => (await this.accounts.findById(id))?.name,
        );
        return debts.map((debt) => ({
            debt,
            contactName: contactNames.get(debt.contactId) ?? "",
            accountName: accountNames.get(debt.creditorAccountId) ?? "",
        }));
    }

    async buildOne(debt: PersonalDebt): Promise<PersonalDebtView> {
        return (await this.build([debt]))[0];
    }

    private async names(
        ids: readonly string[],
        lookup: (id: string) => Promise<string | undefined>,
    ): Promise<Map<string, string>> {
        const found = new Map<string, string>();
        for (const id of new Set(ids)) {
            const name = await lookup(id);
            if (name !== undefined) found.set(id, name);
        }
        return found;
    }
}
