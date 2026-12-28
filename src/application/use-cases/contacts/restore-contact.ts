import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { Contact } from "../../../domain/entities/contact.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { contactSnapshot } from "../../event-snapshots.js";
import { requireOwnedContact } from "../../require-owned-contact.js";
import type { RequestContext } from "../../request-context.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { assertActiveCapacity, assertUnique } from "./contact-rules.js";
import { DEFAULT_RESOURCE_LIMITS } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";

export class RestoreContact {
    constructor(
        private readonly contacts: IContactRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
    ) {}

    async execute(input: { contactId: string; context: RequestContext }): Promise<Contact> {
        const { context } = input;
        return this.unitOfWork.run(async () => {
            await this.contacts.lockOwner(context.ownerUserId);
            const contact = await requireOwnedContact(this.contacts, input.contactId, context.ownerUserId);
            const restored = contact.reactivate();
            await assertActiveCapacity(this.contacts, context.ownerUserId, this.limits);
            await assertUnique(this.contacts, restored);
            await this.contacts.save(restored);
            await this.domainEvents.record({
                type: DomainEventType.CONTACT_RESTORED,
                aggregateId: contact.id,
                groupId: null,
                context,
                before: contactSnapshot(contact),
                after: contactSnapshot(restored),
            });
            return restored;
        });
    }
}
