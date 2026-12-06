import { ShoppingListStatus } from "../enums.js";
import { DomainValidationError, ShoppingListItemAlreadyPurchasedError, ShoppingListNotOpenError } from "../errors.js";

export const SHOPPING_NAME_MAX_LENGTH = 120;
export const ITEM_QUANTITY_MAX = 9999;

export interface ShoppingListProps {
    id: string;
    groupId: string;
    name: string;
    createdBy: string;
    status: ShoppingListStatus;
    createdAt: Date;
    updatedAt: Date;
}

function validName(name: string, label: string): string {
    const trimmed = name.trim();
    if (trimmed.length < 1 || trimmed.length > SHOPPING_NAME_MAX_LENGTH) {
        throw new DomainValidationError(`${label} name must have between 1 and 120 characters`);
    }
    return trimmed;
}

function validPrice(value: number, label: string): number {
    if (!Number.isSafeInteger(value) || value < 1) {
        throw new DomainValidationError(`${label} must be a positive integer`);
    }
    return value;
}

export class ShoppingList {
    readonly id: string;
    readonly groupId: string;
    readonly name: string;
    readonly createdBy: string;
    readonly createdAt: Date;
    private status: ShoppingListStatus;
    private updatedAtValue: Date;

    private constructor(props: ShoppingListProps) {
        this.id = props.id;
        this.groupId = props.groupId;
        this.name = props.name;
        this.createdBy = props.createdBy;
        this.status = props.status;
        this.createdAt = props.createdAt;
        this.updatedAtValue = props.updatedAt;
    }

    static create(props: { id: string; groupId: string; name: string; createdBy: string; now?: Date }): ShoppingList {
        const now = props.now ?? new Date();
        return new ShoppingList({
            id: props.id,
            groupId: props.groupId.toLowerCase(),
            name: validName(props.name, "list"),
            createdBy: props.createdBy.toLowerCase(),
            status: ShoppingListStatus.OPEN,
            createdAt: now,
            updatedAt: now,
        });
    }

    static restore(props: ShoppingListProps): ShoppingList {
        validName(props.name, "list");
        if (!Object.values(ShoppingListStatus).includes(props.status)) {
            throw new DomainValidationError("shopping list status is not valid");
        }
        return new ShoppingList(props);
    }

    toProps(): ShoppingListProps {
        return {
            id: this.id,
            groupId: this.groupId,
            name: this.name,
            createdBy: this.createdBy,
            status: this.status,
            createdAt: this.createdAt,
            updatedAt: this.updatedAtValue,
        };
    }

    get currentStatus(): ShoppingListStatus {
        return this.status;
    }

    get updatedAt(): Date {
        return this.updatedAtValue;
    }

    assertOpen(): void {
        if (this.status !== ShoppingListStatus.OPEN) throw new ShoppingListNotOpenError("shopping list is not open");
    }

    close(at: Date = new Date()): void {
        this.status = ShoppingListStatus.PURCHASED;
        this.updatedAtValue = at;
    }

    cancel(at: Date = new Date()): void {
        this.status = ShoppingListStatus.CANCELLED;
        this.updatedAtValue = at;
    }
}

export interface ShoppingListItemProps {
    id: string;
    listId: string;
    groupId: string;
    name: string;
    quantity: number;
    estimatedPriceInCents: number | null;
    addedBy: string;
    purchasedBy: string | null;
    purchasedPriceInCents: number | null;
    purchasedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

function validQuantity(quantity: number): number {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > ITEM_QUANTITY_MAX) {
        throw new DomainValidationError(`quantity must be an integer between 1 and ${String(ITEM_QUANTITY_MAX)}`);
    }
    return quantity;
}

function validEstimated(value: number | null): number | null {
    return value === null ? null : validPrice(value, "estimated price");
}

export class ShoppingListItem {
    readonly id: string;
    readonly listId: string;
    readonly groupId: string;
    readonly name: string;
    readonly quantity: number;
    readonly estimatedPriceInCents: number | null;
    readonly addedBy: string;
    readonly createdAt: Date;
    private purchasedBy: string | null;
    private purchasedPrice: number | null;
    private purchasedAtValue: Date | null;
    private updatedAtValue: Date;

    private constructor(props: ShoppingListItemProps) {
        this.id = props.id;
        this.listId = props.listId;
        this.groupId = props.groupId;
        this.name = props.name;
        this.quantity = props.quantity;
        this.estimatedPriceInCents = props.estimatedPriceInCents;
        this.addedBy = props.addedBy;
        this.createdAt = props.createdAt;
        this.purchasedBy = props.purchasedBy;
        this.purchasedPrice = props.purchasedPriceInCents;
        this.purchasedAtValue = props.purchasedAt;
        this.updatedAtValue = props.updatedAt;
    }

    static create(props: {
        id: string;
        listId: string;
        groupId: string;
        name: string;
        quantity?: number;
        estimatedPriceInCents?: number | null;
        addedBy: string;
        now?: Date;
    }): ShoppingListItem {
        const now = props.now ?? new Date();
        return new ShoppingListItem({
            id: props.id,
            listId: props.listId,
            groupId: props.groupId.toLowerCase(),
            name: validName(props.name, "item"),
            quantity: validQuantity(props.quantity ?? 1),
            estimatedPriceInCents: validEstimated(props.estimatedPriceInCents ?? null),
            addedBy: props.addedBy.toLowerCase(),
            purchasedBy: null,
            purchasedPriceInCents: null,
            purchasedAt: null,
            createdAt: now,
            updatedAt: now,
        });
    }

    static restore(props: ShoppingListItemProps): ShoppingListItem {
        validName(props.name, "item");
        validQuantity(props.quantity);
        validEstimated(props.estimatedPriceInCents);
        const purchaseFields = [props.purchasedBy, props.purchasedPriceInCents, props.purchasedAt];
        const present = purchaseFields.filter((value) => value !== null).length;
        if (present !== 0 && present !== purchaseFields.length) {
            throw new DomainValidationError("purchase data must be complete or absent");
        }
        if (props.purchasedPriceInCents !== null) validPrice(props.purchasedPriceInCents, "purchase price");
        return new ShoppingListItem(props);
    }

    toProps(): ShoppingListItemProps {
        return {
            id: this.id,
            listId: this.listId,
            groupId: this.groupId,
            name: this.name,
            quantity: this.quantity,
            estimatedPriceInCents: this.estimatedPriceInCents,
            addedBy: this.addedBy,
            purchasedBy: this.purchasedBy,
            purchasedPriceInCents: this.purchasedPrice,
            purchasedAt: this.purchasedAtValue,
            createdAt: this.createdAt,
            updatedAt: this.updatedAtValue,
        };
    }

    get isPurchased(): boolean {
        return this.purchasedBy !== null;
    }

    get purchasedByUserId(): string | null {
        return this.purchasedBy;
    }

    get purchasedPriceInCents(): number | null {
        return this.purchasedPrice;
    }

    get purchasedAt(): Date | null {
        return this.purchasedAtValue;
    }

    get updatedAt(): Date {
        return this.updatedAtValue;
    }

    purchase(userId: string, priceInCents: number, at: Date = new Date()): void {
        validPrice(priceInCents, "purchase price");
        if (this.isPurchased) throw new ShoppingListItemAlreadyPurchasedError("item is already purchased");
        this.purchasedBy = userId.toLowerCase();
        this.purchasedPrice = priceInCents;
        this.purchasedAtValue = at;
        this.updatedAtValue = at;
    }
}
