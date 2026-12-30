import type { ObjectLiteral, SelectQueryBuilder } from "typeorm";
import { isCustomPersonalCategory, OTHER_PERSONAL_CATEGORY } from "../../domain/category-list.js";

export function applyCategoryFilter(builder: SelectQueryBuilder<ObjectLiteral>, alias: string, category: string): void {
    if (isCustomPersonalCategory(category)) {
        builder.andWhere(`${alias}.categoria_propia_id = :category`, { category });
        return;
    }
    builder.andWhere(`${alias}.category = :category`, { category });
    // Las propias guardan OTHER en la columna antigua y no son «Otro».
    if (category === OTHER_PERSONAL_CATEGORY) builder.andWhere(`${alias}.categoria_propia_id IS NULL`);
}
