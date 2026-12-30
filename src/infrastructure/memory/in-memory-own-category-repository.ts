import type { CategoryScope, OwnCategory } from "../../domain/category-list.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type { IOwnCategoryRepository } from "../../domain/repositories/own-category-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";

export type CategoryReferenceSource = (categoryId: string) => Promise<boolean>;

const sameScope = (row: OwnCategory, scope: CategoryScope): boolean =>
    "userId" in scope ? row.userId === scope.userId : row.groupId === scope.groupId;

export class InMemoryOwnCategoryRepository implements IOwnCategoryRepository, SnapshotCapable {
    private readonly store = new MemoryStore<OwnCategory>();

    constructor(private readonly references: readonly CategoryReferenceSource[] = []) {}

    listByScope(scope: CategoryScope): Promise<OwnCategory[]> {
        return Promise.resolve(
            this.store
                .values()
                .filter((row) => sameScope(row, scope))
                .map((row) => ({ ...row })),
        );
    }

    save(category: OwnCategory): Promise<void> {
        const duplicate = this.store
            .values()
            .some(
                (row) =>
                    row.id !== category.id &&
                    row.userId === category.userId &&
                    row.groupId === category.groupId &&
                    ((category.base !== null && row.base === category.base) ||
                        (category.name !== null && row.name?.toLowerCase() === category.name.toLowerCase())),
            );
        if (duplicate) return Promise.reject(new UniqueConstraintViolationError("category already exists"));
        this.store.set(category.id, { ...category });
        return Promise.resolve();
    }

    delete(id: string): Promise<void> {
        this.store.remove(id);
        return Promise.resolve();
    }

    deleteByUser(userId: string): Promise<void> {
        for (const row of this.store.values()) if (row.userId === userId) this.store.remove(row.id);
        return Promise.resolve();
    }

    async isReferenced(id: string): Promise<boolean> {
        for (const references of this.references) if (await references(id)) return true;
        return false;
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
