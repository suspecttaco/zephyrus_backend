import { randomUUID } from "node:crypto";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { ShoppingList } from "../../../domain/entities/shopping-list.js";
import { Permission } from "../../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../../domain/repositories/group-repository.js";
import type { IShoppingListRepository } from "../../../domain/repositories/shopping-list-repository.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { shoppingListSnapshot } from "../../event-snapshots.js";
import { authorizeInGroupLocked } from "../../guards/authorize-in-group.js";
import { asReference } from "../../guards/group-references.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export class CreateShoppingListForGroup {
    constructor(
        private readonly groups: IGroupRepository,
        private readonly memberships: IGroupMembershipRepository,
        private readonly shoppingLists: IShoppingListRepository,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    execute(input: { context: AuthenticatedContext; groupId: string; name: string }): Promise<ShoppingList> {
        return this.unitOfWork.run(async () => {
            const { group } = await asReference(
                authorizeInGroupLocked({
                    context: input.context,
                    groupId: input.groupId,
                    permission: Permission.RESOURCE_WRITE_OWN,
                    groups: this.groups,
                    memberships: this.memberships,
                }),
            );
            const list = ShoppingList.create({
                id: randomUUID(),
                groupId: group.id,
                name: input.name,
                createdBy: input.context.ownerUserId,
            });
            await this.shoppingLists.save(list);
            await this.domainEvents.record({
                type: DomainEventType.SHOPPING_LIST_CREATED,
                aggregateId: list.id,
                groupId: group.id,
                context: input.context,
                payload: { name: list.name },
                after: shoppingListSnapshot(list),
            });
            return list;
        });
    }
}
