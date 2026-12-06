import type { IPersonalDebtRepository } from "../domain/repositories/personal-debt-repository.js";
import type { ContactUsage } from "./contact-usage.js";

export class PersonalDebtContactUsage implements ContactUsage {
    constructor(private readonly debts: IPersonalDebtRepository) {}

    hasOpenDebts(contactId: string): Promise<boolean> {
        return this.debts.hasOpenForContact(contactId);
    }

    hasAnyDebt(contactId: string): Promise<boolean> {
        return this.debts.hasAnyForContact(contactId);
    }
}
