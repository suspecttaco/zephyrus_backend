export interface AttemptWindow {
    count: number;
    ttlMs: number;
}

export interface LoginAttemptStore {
    read(key: string): Promise<AttemptWindow>;
    increment(key: string, windowMs: number): Promise<AttemptWindow>;
    remove(key: string): Promise<void>;
}
