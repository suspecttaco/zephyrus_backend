import { activeCategoryCount, type CategoryItem } from "../../../domain/category-list.js";
import type { CategoryResolver } from "../../category-resolver.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { DEFAULT_RESOURCE_LIMITS, type ResourceLimits } from "../../resource-limits.js";
import type { CategoryAccess } from "./category-access.js";

export interface ScopedCategoryList {
    data: CategoryItem[];
    limit: number;
    used: number;
}

export class ListScopedCategories {
    constructor(
        private readonly access: CategoryAccess,
        private readonly resolver: CategoryResolver,
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
    ) {}

    async execute(input: { context: AuthenticatedContext; targetId: string }): Promise<ScopedCategoryList> {
        const scope = await this.access.read(input.context, input.targetId);
        const data = await this.resolver.list(scope);
        return { data, limit: this.limits[this.access.resources.active], used: activeCategoryCount(data) };
    }
}
