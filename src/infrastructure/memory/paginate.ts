import type { Page, PageQuery, SortDirection } from "../../domain/repositories/pagination.js";

export function paginate<T>(items: readonly T[], query: PageQuery): Page<T> {
    const start = (query.page - 1) * query.limit;
    return { items: items.slice(start, start + query.limit), total: items.length };
}

function compareKeys(left: string | number, right: string | number): number {
    if (typeof left === "number" && typeof right === "number") return left - right;
    // UTF-8 conserva el orden por punto de código (COLLATE "C"); comparar con < usaría unidades UTF-16.
    return Buffer.compare(Buffer.from(String(left)), Buffer.from(String(right)));
}

// Los elementos llegan en orden de inserción: ese índice desempata en la misma dirección que la clave (como `seq`).
export function sortedBy<T>(items: readonly T[], key: (item: T) => string | number, direction: SortDirection): T[] {
    const sign = direction === "asc" ? 1 : -1;
    return items
        .map((item, position) => ({ item, position, value: key(item) }))
        .sort((a, b) => sign * (compareKeys(a.value, b.value) || a.position - b.position))
        .map(({ item }) => item);
}

export function sameDeletion(left: Date | null, right: Date | null): boolean {
    return left?.getTime() === right?.getTime();
}

// Los puertos son asíncronos: un error de dominio debe llegar como promesa rechazada, no como excepción síncrona.
export function attempt<T>(operation: () => T): Promise<T> {
    try {
        return Promise.resolve(operation());
    } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
}
