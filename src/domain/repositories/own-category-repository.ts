import type { CategoryScope, OwnCategory } from "../category-list.js";

export interface IOwnCategoryRepository {
    // En orden de creación.
    listByScope(scope: CategoryScope): Promise<OwnCategory[]>;
    save(category: OwnCategory): Promise<void>;
    delete(id: string): Promise<void>;
    deleteByUser(userId: string): Promise<void>;
    // Algún registro, también eliminado, apunta a la categoría propia.
    isReferenced(id: string): Promise<boolean>;
}
