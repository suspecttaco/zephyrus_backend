import { DomainEventType } from "../../../domain/domain-event-types.js";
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

export class DeleteContact {
    constructor(
        private readonly contacts: IContactRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly usage: ContactUsage = noContactUsage,
    ) {}

    async execute(input: { contactId: string; context: RequestContext }): Promise<void> {
        const { context } = input;
        return this.unitOfWork.run(async () => {
            await this.contacts.lockOwner(context.ownerUserId);
            const contact = await requireOwnedContact(this.contacts, input.contactId, context.ownerUserId);
            if (await this.usage.hasAnyDebt(contact.id)) {
                throw new BusinessConflictError("contact was used in a debt; archive it instead");
            }
            await this.contacts.delete(contact.id);
            await this.domainEvents.record({
                type: DomainEventType.CONTACT_DELETED,
                aggregateId: contact.id,
                groupId: null,
                context,
                before: contactSnapshot(contact),
            });
        });
    }
}
