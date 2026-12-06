import type { ObjectLiteral, SelectQueryBuilder } from "typeorm";
import type { Page, PageQuery, SortDirection } from "../../domain/repositories/pagination.js";

export function offsetOf(query: PageQuery): number {
    return (query.page - 1) * query.limit;
}

// `expression` sale siempre de un mapa constante por repositorio, nunca de la entrada del usuario.
export function applyOrder<T extends ObjectLiteral>(
    builder: SelectQueryBuilder<T>,
    expression: string,
    seqColumn: string,
    order: SortDirection,
): SelectQueryBuilder<T> {
    const direction = order === "asc" ? "ASC" : "DESC";
    return builder.orderBy(expression, direction).addOrderBy(seqColumn, direction);
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let start = 0; start < items.length; start += size) {
        chunks.push(items.slice(start, start + size));
    }
    return chunks;
}

// Una página parcial ya delimita el total (offset + filas); solo las llenas, o las vacías fuera del inicio, necesitan
// el conteo. getCount descarta el ORDER BY por su cuenta.
export async function pageWithTotal<E extends ObjectLiteral, T>(
    builder: SelectQueryBuilder<E>,
    query: PageQuery,
    map: (row: E) => T,
): Promise<Page<T>> {
    const offset = offsetOf(query);
    const rows = await builder.clone().offset(offset).limit(query.limit).getMany();
    if (rows.length > 0 && rows.length < query.limit) return { items: rows.map(map), total: offset + rows.length };
    if (rows.length === 0 && offset === 0) return { items: [], total: 0 };
    return { items: rows.map(map), total: await builder.getCount() };
}
