import { resolveCategoryList, type CategoryItem } from "../../../domain/category-list.js";
import type { IOwnCategoryRepository } from "../../../domain/repositories/own-category-repository.js";
import type { CategoryResolver } from "../../category-resolver.js";
import type { AuthenticatedContext } from "../../request-context.js";
import { DEFAULT_RESOURCE_LIMITS, type ResourceLimits } from "../../resource-limits.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { CategoryAccess } from "./category-access.js";
import { assertNameFree, assertRoomForActive, requireCategory } from "./category-rules.js";

export class RestoreScopedCategory {
    constructor(
        private readonly access: CategoryAccess,
        private readonly resolver: CategoryResolver,
        private readonly categories: IOwnCategoryRepository,
        private readonly unitOfWork: UnitOfWork,
        private readonly now: () => Date = () => new Date(),
        private readonly limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS,
    ) {}

    execute(input: { context: AuthenticatedContext; targetId: string; categoryId: string }): Promise<CategoryItem> {
        return this.unitOfWork.run(async () => {
            const scope = await this.access.lockForWrite(input.context, input.targetId);
            const rows = await this.categories.listByScope(scope);
            const items = resolveCategoryList(await this.resolver.bases(scope), rows);
            const item = requireCategory(items, input.categoryId);
            const row = rows.find((candidate) => (item.base ? candidate.base : candidate.id) === item.id);
            if (!item.archived || !row) return item;
            assertNameFree(
                items.filter((candidate) => !candidate.archived),
                item.name,
                item.id,
            );
            assertRoomForActive(this.access, items, this.limits);
            if (item.base && row.name === null) await this.categories.delete(row.id);
            else await this.categories.save({ ...row, archivedAt: null, updatedAt: this.now() });
            return { ...item, archived: false };
        });
    }
}
