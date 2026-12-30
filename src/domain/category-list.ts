import { MovementCategory } from "./enums.js";
import { FieldValidationError } from "./errors.js";
import { OTHERS_CATEGORY_ID } from "./expense-category-catalog.js";
import { isUuid } from "./identifiers.js";
import { stripAccents } from "./search-text.js";

export const MAX_ACTIVE_CATEGORIES = 15;
export const MAX_OWN_CATEGORY_ROWS = 100;
export const CATEGORY_NAME_MAX_LENGTH = 40;

export interface BaseCategory {
    id: string;
    name: string;
    // Destino de lo que no tiene categoría: se renombra, pero no se quita.
    protected: boolean;
}

export const PERSONAL_BASE_CATEGORIES: readonly BaseCategory[] = [
    { id: MovementCategory.GROCERIES, name: "Supermercado", protected: false },
    { id: MovementCategory.RENT, name: "Renta", protected: false },
    { id: MovementCategory.TRANSPORT, name: "Transporte", protected: false },
    { id: MovementCategory.UTILITIES, name: "Servicios", protected: false },
    { id: MovementCategory.ENTERTAINMENT, name: "Entretenimiento", protected: false },
    { id: MovementCategory.OTHER, name: "Otro", protected: true },
];

// Destino de lo que no tiene categoría: nunca se archiva, así que asignarla no requiere comprobación.
export const OTHER_PERSONAL_CATEGORY: string = MovementCategory.OTHER;

// Una categoría personal se nombra por su código predeterminado o por el uuid de una propia.
export function isCustomPersonalCategory(key: string): boolean {
    return isUuid(key);
}

export function isPersonalCategoryKey(key: string): boolean {
    return isCustomPersonalCategory(key) || PERSONAL_BASE_CATEGORIES.some((base) => base.id === key);
}

export function householdBaseCategories(categories: readonly { id: string; name: string }[]): BaseCategory[] {
    return categories.map(({ id, name }) => ({ id, name, protected: id === OTHERS_CATEGORY_ID }));
}

export type CategoryScope = { userId: string } | { groupId: string };

// Con `base` es un cambio sobre una predeterminada y su id público es `base`; sin ella es una categoría propia.
export interface OwnCategory {
    id: string;
    userId: string | null;
    groupId: string | null;
    base: string | null;
    name: string | null;
    archivedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

export interface CategoryItem {
    id: string;
    name: string;
    base: boolean;
    protected: boolean;
    archived: boolean;
}

// Las propias llegan ya en orden de creación.
export function resolveCategoryList(bases: readonly BaseCategory[], rows: readonly OwnCategory[]): CategoryItem[] {
    const overrides = new Map(rows.flatMap((row) => (row.base === null ? [] : [[row.base, row] as const])));
    const predefined = bases.map((base) => {
        const override = overrides.get(base.id);
        return {
            id: base.id,
            name: override?.name ?? base.name,
            base: true,
            protected: base.protected,
            archived: !base.protected && override !== undefined && override.archivedAt !== null,
        };
    });
    const own = rows
        .filter((row) => row.base === null)
        .map((row) => ({
            id: row.id,
            name: row.name ?? "",
            base: false,
            protected: false,
            archived: row.archivedAt !== null,
        }));
    return [...predefined, ...own];
}

export function activeCategoryCount(items: readonly CategoryItem[]): number {
    return items.filter((item) => !item.archived).length;
}

export function categoryNameKey(name: string): string {
    return stripAccents(name.trim()).toLowerCase();
}

export function categoryName(value: string): string {
    const name = value.trim();
    if (name === "" || name.length > CATEGORY_NAME_MAX_LENGTH) {
        throw new FieldValidationError(
            "name",
            `the name must have 1 to ${String(CATEGORY_NAME_MAX_LENGTH)} characters`,
        );
    }
    return name;
}
