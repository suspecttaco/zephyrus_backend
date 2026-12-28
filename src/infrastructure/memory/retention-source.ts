export interface RetentionSource<T> {
    rows(): T[];
    remove(rows: readonly T[]): void;
}
