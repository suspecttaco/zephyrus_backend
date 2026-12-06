export type Interceptor = (method: string, args: unknown[]) => Promise<void> | void;

export interface Counted<T> {
    repo: T;
    calls: Record<string, number>;
    intercept: (interceptor: Interceptor | undefined) => void;
}

// Proxy que cuenta las llamadas por método y permite inyectar fallos o compuertas antes de delegar.
export function counting<T extends object>(inner: T): Counted<T> {
    const calls: Record<string, number> = {};
    let interceptor: Interceptor | undefined;
    const repo = new Proxy(inner, {
        get(target, property, receiver) {
            const value: unknown = Reflect.get(target, property, receiver);
            if (typeof value !== "function" || typeof property !== "string") return value;
            return async (...args: unknown[]) => {
                calls[property] = (calls[property] ?? 0) + 1;
                await interceptor?.(property, args);
                return (value as (...rest: unknown[]) => unknown).apply(target, args);
            };
        },
    });
    return {
        repo,
        calls,
        intercept: (next) => {
            interceptor = next;
        },
    };
}
