export interface PageQuery {
    page: number;
    limit: number;
}

export interface Page<T> {
    items: T[];
    total: number;
}

export interface ReadOptions {
    includeDeleted?: boolean;
}

export type SortDirection = "asc" | "desc";

export interface SortQuery<F extends string> {
    sortBy?: F;
    order?: SortDirection;
}
