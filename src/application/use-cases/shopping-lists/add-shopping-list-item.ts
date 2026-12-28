import { randomUUID } from "node:crypto";
import { DomainEventType } from "../../../domain/domain-event-types.js";
import { ShoppingListItem } from "../../../domain/entities/shopping-list.js";
import { Permission } from "../../../domain/permissions.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { shoppingListSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { authorizeShoppingList, reloadShoppingListLocked } from "./shopping-list-access.js";
import type { ShoppingListAccessRepositories } from "./shopping-list-access.js";
import { DEFAULT_RESOURCE_LIMITS, assertWithinLimit } from "../../resource-limits.js";
import type { ResourceLimits } from "../../resource-limits.js";
import { countShoppingListItems } from "../../resource-usage.js";

export class AddShoppingListItem {
    constructor(
        private readonly access: ShoppingListAccessRepositories,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
    ) {}

    execute(input: {
        context: AuthenticatedContext;
        listId: string;
        name: string;
        quantity?: number;
        estimatedPriceInCents?: number | null;
    }): Promise<ShoppingListItem> {
        const { context } = input;
        return this.unitOfWork.run(async () => {
            const { resource } = await authorizeShoppingList(
                this.access,
                context,
                input.listId,
                Permission.RESOURCE_WRITE_OWN,
            );
            const list = await reloadShoppingListLocked(this.access, resource.list);
            list.assertOpen();
            const items = await countShoppingListItems(this.access.shoppingLists, list.id);
            assertWithinLimit("shopping_list_items", items, this.limits);
            const item = ShoppingListItem.create({
                id: randomUUID(),
                listId: list.id,
                groupId: list.groupId,
                name: input.name,
                quantity: input.quantity,
                estimatedPriceInCents: input.estimatedPriceInCents ?? null,
                addedBy: context.ownerUserId,
            });
            await this.access.shoppingLists.saveItem(item);
            await this.domainEvents.record({
                type: DomainEventType.SHOPPING_LIST_ITEM_ADDED,
                aggregateId: list.id,
                groupId: list.groupId,
                context,
                payload: { listId: list.id, itemId: item.id },
                after: shoppingListSnapshot(list),
            });
            return item;
        });
    }
}
