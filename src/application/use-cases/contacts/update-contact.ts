import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { Contact } from "../../../domain/entities/contact.js";
import { BusinessConflictError } from "../../../domain/errors.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";
import type { ContactUsage } from "../../contact-usage.js";
import { noContactUsage } from "../../contact-usage.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { contactSnapshot } from "../../event-snapshots.js";
import { requireOwnedContact } from "../../require-owned-contact.js";
import type { RequestContext } from "../../request-context.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { assertUnique } from "./contact-rules.js";

export interface ContactChanges {
    name?: string;
    // null quita el correo; ausente lo deja igual.
    email?: string | null;
}

export class UpdateContact {
    constructor(
        private readonly contacts: IContactRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly usage: ContactUsage = noContactUsage,
    ) {}

    async execute(input: { contactId: string; context: RequestContext; changes: ContactChanges }): Promise<Contact> {
        const { context, changes } = input;
        return this.unitOfWork.run(async () => {
            await this.contacts.lockOwner(context.ownerUserId);
            const contact = await requireOwnedContact(this.contacts, input.contactId, context.ownerUserId);

            let updated = contact;
            if (changes.name !== undefined) updated = updated.rename(changes.name);
            if (changes.email !== undefined) updated = updated.changeEmail(changes.email);

            if (
                updated.email?.toString() !== contact.email?.toString() &&
                (await this.usage.hasOpenDebts(contact.id))
            ) {
                throw new BusinessConflictError("contact email cannot change while it has open debts");
            }
            await assertUnique(this.contacts, updated);
            await this.contacts.save(updated);
            await this.domainEvents.record({
                type: DomainEventType.CONTACT_UPDATED,
                aggregateId: contact.id,
                groupId: null,
                context,
                before: contactSnapshot(contact),
                after: contactSnapshot(updated),
            });
            return updated;
        });
    }
}
