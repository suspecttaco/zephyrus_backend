import {
    activeCategoryCount,
    categoryNameKey,
    type CategoryItem,
    type CategoryScope,
    type OwnCategory,
} from "../../../domain/category-list.js";
import { CategoryConflictError, NotFoundError } from "../../../domain/errors.js";
import { assertWithinLimit, type ResourceLimits } from "../../resource-limits.js";
import type { CategoryAccess } from "./category-access.js";

export function requireCategory(items: readonly CategoryItem[], categoryId: string): CategoryItem {
    const item = items.find((candidate) => candidate.id === categoryId);
    if (!item) throw new NotFoundError("category not found");
    return item;
}

export function assertNameFree(items: readonly CategoryItem[], name: string, ownId?: string): void {
    const key = categoryNameKey(name);
    const others = items.filter((item) => item.id !== ownId && categoryNameKey(item.name) === key);
    const taken = others.find((item) => !item.archived) ?? others.at(0);
    if (taken) {
        throw new CategoryConflictError(taken.archived ? "name_archived" : "name_taken", { categoryId: taken.id });
    }
}

export function assertRoomForActive(
    access: CategoryAccess,
    items: readonly CategoryItem[],
    limits: ResourceLimits,
): void {
    assertWithinLimit(access.resources.active, activeCategoryCount(items), limits);
}

export function newOwnCategory(
    scope: CategoryScope,
    fields: Pick<OwnCategory, "id" | "base" | "name">,
    at: Date,
): OwnCategory {
    return {
        ...fields,
        userId: "userId" in scope ? scope.userId : null,
        groupId: "groupId" in scope ? scope.groupId : null,
        archivedAt: null,
        createdAt: at,
        updatedAt: at,
    };
}
