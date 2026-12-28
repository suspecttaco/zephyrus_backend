import { randomUUID } from "node:crypto";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { Contact } from "../../../domain/entities/contact.js";
import type { IContactRepository } from "../../../domain/repositories/contact-repository.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { contactSnapshot } from "../../event-snapshots.js";
import type { RequestContext } from "../../request-context.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { assertTotalCapacity, assertUnique } from "./contact-rules.js";
import { DEFAULT_RESOURCE_LIMITS } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";

export class CreateContact {
    constructor(
        private readonly contacts: IContactRepository,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
    ) {}

    async execute(input: { context: RequestContext; name: string; email?: string | null }): Promise<Contact> {
        const { context } = input;
        return this.unitOfWork.run(async () => {
            // El bloqueo va antes del conteo y de las lecturas de unicidad: así ninguna alta concurrente los ve viejos.
            await this.contacts.lockOwner(context.ownerUserId);
            await assertTotalCapacity(this.contacts, context.ownerUserId, this.limits);
            const contact = Contact.create({
                id: randomUUID(),
                ownerUserId: context.ownerUserId,
                name: input.name,
                email: input.email,
            });
            await assertUnique(this.contacts, contact);
            await this.contacts.save(contact);
            await this.domainEvents.record({
                type: DomainEventType.CONTACT_CREATED,
                aggregateId: contact.id,
                groupId: null,
                context,
                after: contactSnapshot(contact),
            });
            return contact;
        });
    }
}
