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

export class ArchiveContact {
    constructor(
        private readonly contacts: IContactRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly usage: ContactUsage = noContactUsage,
    ) {}

    async execute(input: { contactId: string; context: RequestContext }): Promise<Contact> {
        const { context } = input;
        return this.unitOfWork.run(async () => {
            await this.contacts.lockOwner(context.ownerUserId);
            const contact = await requireOwnedContact(this.contacts, input.contactId, context.ownerUserId);
            const archived = contact.archive();
            if (await this.usage.hasOpenDebts(contact.id)) {
                throw new BusinessConflictError("contact has open debts and cannot be archived");
            }
            await this.contacts.save(archived);
            await this.domainEvents.record({
                type: DomainEventType.CONTACT_ARCHIVED,
                aggregateId: contact.id,
                groupId: null,
                context,
                before: contactSnapshot(contact),
                after: contactSnapshot(archived),
            });
            return archived;
        });
    }
}
