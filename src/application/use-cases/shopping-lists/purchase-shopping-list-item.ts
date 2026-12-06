import { DomainEventType } from "../../../domain/domain-event-types.js";
import type { ShoppingListItem } from "../../../domain/entities/shopping-list.js";
import { NotFoundError } from "../../../domain/errors.js";
import { Permission } from "../../../domain/permissions.js";
import { noopDomainEventRecorder } from "../../domain-event-recorder.js";
import type { DomainEventRecorder } from "../../domain-event-recorder.js";
import { shoppingListSnapshot } from "../../event-snapshots.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import { authorizeShoppingList, reloadShoppingListLocked } from "./shopping-list-access.js";
import type { ShoppingListAccessRepositories } from "./shopping-list-access.js";

export class PurchaseShoppingListItem {
    constructor(
        private readonly access: ShoppingListAccessRepositories,
        private readonly unitOfWork: UnitOfWork,
        private readonly domainEvents: DomainEventRecorder = noopDomainEventRecorder,
    ) {}

    execute(input: {
        context: AuthenticatedContext;
        listId: string;
        itemId: string;
        priceInCents: number;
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
            const item = await this.access.shoppingLists.findItem(input.itemId);
            if (item?.listId !== list.id) throw new NotFoundError("item not found");
            item.purchase(context.ownerUserId, input.priceInCents);
            await this.access.shoppingLists.saveItem(item);
            await this.domainEvents.record({
                type: DomainEventType.SHOPPING_LIST_ITEM_PURCHASED,
                aggregateId: list.id,
                groupId: list.groupId,
                context,
                payload: { listId: list.id, itemId: item.id, priceInCents: input.priceInCents },
                after: shoppingListSnapshot(list),
            });
            return item;
        });
    }
}
