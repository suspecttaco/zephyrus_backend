import { randomUUID } from "node:crypto";
import { categoryName, resolveCategoryList, type CategoryItem } from "../../../domain/category-list.js";
import type { IOwnCategoryRepository } from "../../../domain/repositories/own-category-repository.js";
import type { CategoryResolver } from "../../category-resolver.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { assertWithinLimit, DEFAULT_RESOURCE_LIMITS, type ResourceLimits } from "../../resource-limits.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { CategoryAccess } from "./category-access.js";
import { assertNameFree, assertRoomForActive, newOwnCategory } from "./category-rules.js";

export class CreateScopedCategory {
    constructor(
        private readonly access: CategoryAccess,
        private readonly resolver: CategoryResolver,
        private readonly categories: IOwnCategoryRepository,
        private readonly unitOfWork: UnitOfWork,
        private readonly now: () => Date = () => new Date(),
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
    ) {}

    execute(input: { context: AuthenticatedContext; targetId: string; name: string }): Promise<CategoryItem> {
        return this.unitOfWork.run(async () => {
            const scope = await this.access.lockForWrite(input.context, input.targetId);
            const name = categoryName(input.name);
            const rows = await this.categories.listByScope(scope);
            const items = resolveCategoryList(await this.resolver.bases(scope), rows);
            assertNameFree(items, name);
            assertRoomForActive(this.access, items, this.limits);
            const own = rows.filter((row) => row.base === null).length;
            assertWithinLimit(this.access.resources.total, own, this.limits);
            const id = randomUUID();
            await this.categories.save(newOwnCategory(scope, { id, base: null, name }, this.now()));
            return { id, name, base: false, protected: false, archived: false };
        });
    }
}
