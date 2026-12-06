import type { Request, Response } from "express";
import type { AddShoppingListItem } from "../../application/use-cases/shopping-lists/add-shopping-list-item.js";
import type { CreateShoppingListForGroup } from "../../application/use-cases/shopping-lists/create-shopping-list-for-group.js";
import type { GetShoppingList } from "../../application/use-cases/shopping-lists/get-shopping-list.js";
import type { ListShoppingListItems } from "../../application/use-cases/shopping-lists/list-shopping-list-items.js";
import { EMPTY_SUMMARY } from "../../application/use-cases/shopping-lists/get-shopping-list.js";
import type { ListShoppingLists } from "../../application/use-cases/shopping-lists/list-shopping-lists.js";
import type { PurchaseShoppingListItem } from "../../application/use-cases/shopping-lists/purchase-shopping-list-item.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import {
    createShoppingListItemSchema,
    createShoppingListSchema,
    purchaseShoppingListItemSchema,
    shoppingListItemQuerySchema,
    shoppingListQuerySchema,
} from "../schemas/shopping-list-schemas.js";
import { serializePage, serializeShoppingList, serializeShoppingListItem } from "../serializers.js";
import { routeParams } from "../route-params.js";
import { idParams, shoppingItemParams } from "../schemas/param-schemas.js";

export interface ShoppingListsControllerDependencies {
    listShoppingLists: ListShoppingLists;
    getShoppingList: GetShoppingList;
    createShoppingList: CreateShoppingListForGroup;
    addItem: AddShoppingListItem;
    listItems: ListShoppingListItems;
    purchaseItem: PurchaseShoppingListItem;
}

export class ShoppingListsController {
    constructor(private readonly deps: ShoppingListsControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { page, limit, sortBy, order, grupo, estado } = parseSearchQuery(shoppingListQuerySchema, req.query);
        const result = await this.deps.listShoppingLists.execute({
            context,
            groupId: grupo,
            status: estado,
            query: { page, limit, sortBy, order },
        });
        res.status(200).json(
            serializePage(result, { page, limit }, (entry) => serializeShoppingList(entry.list, entry.summary)),
        );
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { list, summary } = await this.deps.getShoppingList.execute({
            context,
            listId: routeParams(idParams, req).id,
        });
        res.status(200).json(serializeShoppingList(list, summary));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createShoppingListSchema, req.body);
        const list = await this.deps.createShoppingList.execute({ context, ...body });
        res.status(201).json(serializeShoppingList(list, EMPTY_SUMMARY));
    });

    addItem = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createShoppingListItemSchema, req.body);
        const item = await this.deps.addItem.execute({ context, listId: routeParams(idParams, req).id, ...body });
        res.status(201).json(serializeShoppingListItem(item));
    });

    listItems = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { comprado, ...query } = parseSearchQuery(shoppingListItemQuerySchema, req.query);
        const result = await this.deps.listItems.execute({
            context,
            listId: routeParams(idParams, req).id,
            purchased: comprado,
            query,
        });
        res.status(200).json(serializePage(result, query, serializeShoppingListItem));
    });

    purchaseItem = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const params = routeParams(shoppingItemParams, req);
        const body = parseBody(purchaseShoppingListItemSchema, req.body);
        const item = await this.deps.purchaseItem.execute({
            context,
            listId: params.id,
            itemId: params.itemId,
            ...body,
        });
        res.status(200).json(serializeShoppingListItem(item));
    });
}
