export interface CacheGuard {
    scope: string;
    token: string;
}

export interface CacheStore {
    token(scope: string, ttlMs: number): Promise<string>;
    get(key: string): Promise<string | undefined>;
    put(key: string, value: string, ttlMs: number, guard: CacheGuard): Promise<boolean>;
    bump(scope: string, ttlMs: number): Promise<void>;
}
