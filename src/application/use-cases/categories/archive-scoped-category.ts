import { randomUUID } from "node:crypto";
import { resolveCategoryList } from "../../../domain/category-list.js";
import { CategoryConflictError } from "../../../domain/errors.js";
import type { IOwnCategoryRepository } from "../../../domain/repositories/own-category-repository.js";
import type { CategoryResolver } from "../../category-resolver.js";
import type { AuthenticatedContext } from "../../request-context.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { CategoryAccess } from "./category-access.js";
import { newOwnCategory, requireCategory } from "./category-rules.js";

export class ArchiveScopedCategory {
    constructor(
        private readonly access: CategoryAccess,
        private readonly resolver: CategoryResolver,
        private readonly categories: IOwnCategoryRepository,
        private readonly unitOfWork: UnitOfWork,
        private readonly now: () => Date = () => new Date(),
    ) {}

    execute(input: { context: AuthenticatedContext; targetId: string; categoryId: string }): Promise<void> {
        return this.unitOfWork.run(async () => {
            const scope = await this.access.lockForWrite(input.context, input.targetId);
            const rows = await this.categories.listByScope(scope);
            const item = requireCategory(resolveCategoryList(await this.resolver.bases(scope), rows), input.categoryId);
            if (item.protected) throw new CategoryConflictError("category_protected", { categoryId: item.id });
            if (item.archived) return;
            const at = this.now();
            const uses = await this.access.blockingUses(scope, item.id, at);
            if (uses > 0) throw new CategoryConflictError("category_in_use", { count: uses });
            const row =
                rows.find((candidate) => (item.base ? candidate.base : candidate.id) === item.id) ??
                newOwnCategory(scope, { id: randomUUID(), base: item.id, name: null }, at);
            if (item.base || (await this.categories.isReferenced(item.id))) {
                await this.categories.save({ ...row, archivedAt: at, updatedAt: at });
            } else {
                await this.categories.delete(row.id);
            }
        });
    }
}
