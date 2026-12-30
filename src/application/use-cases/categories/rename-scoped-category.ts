import { randomUUID } from "node:crypto";
import { categoryName, resolveCategoryList, type CategoryItem } from "../../../domain/category-list.js";
import type { IOwnCategoryRepository } from "../../../domain/repositories/own-category-repository.js";
import type { CategoryResolver } from "../../category-resolver.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { CategoryAccess } from "./category-access.js";
import { assertNameFree, newOwnCategory, requireCategory } from "./category-rules.js";

export class RenameScopedCategory {
    constructor(
        private readonly access: CategoryAccess,
        private readonly resolver: CategoryResolver,
        private readonly categories: IOwnCategoryRepository,
        private readonly unitOfWork: UnitOfWork,
        private readonly now: () => Date = () => new Date(),
    ) {}

    execute(input: {
        context: AuthenticatedContext;
        targetId: string;
        categoryId: string;
        name: string;
    }): Promise<CategoryItem> {
        return this.unitOfWork.run(async () => {
            const scope = await this.access.lockForWrite(input.context, input.targetId);
            const bases = await this.resolver.bases(scope);
            const rows = await this.categories.listByScope(scope);
            const items = resolveCategoryList(bases, rows);
            const item = requireCategory(items, input.categoryId);
            const name = categoryName(input.name);
            assertNameFree(items, name, item.id);
            const at = this.now();
            const row = rows.find((candidate) => (item.base ? candidate.base : candidate.id) === item.id);
            const original = item.base && bases.find((base) => base.id === item.id)?.name === name;
            if (original) {
                if (row?.archivedAt === null) await this.categories.delete(row.id);
                else if (row) await this.categories.save({ ...row, name: null, updatedAt: at });
            } else {
                const current = row ?? newOwnCategory(scope, { id: randomUUID(), base: item.id, name }, at);
                await this.categories.save({ ...current, name, updatedAt: at });
            }
            return { ...item, name };
        });
    }
}
