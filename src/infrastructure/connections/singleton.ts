export interface Singleton<T> {
    get(): T;
    peek(): T | undefined;
    close(): Promise<void>;
    resetForTests(): Promise<void>;
}

export interface SingletonOptions<T> {
    name: string;
    create(): T;
    dispose(instance: T): Promise<void>;
}

export function createSingleton<T>(options: SingletonOptions<T>): Singleton<T> {
    let holder: { value: T } | undefined;
    let closing: Promise<void> | undefined;
    let closed = false;

    const close = (): Promise<void> => {
        closed = true;
        closing ??= holder ? options.dispose(holder.value) : Promise.resolve();
        return closing;
    };

    return {
        get() {
            if (closed) throw new Error(`${options.name} singleton is closed`);
            holder ??= { value: options.create() };
            return holder.value;
        },
        peek: () => holder?.value,
        close,
        async resetForTests() {
            await close();
            holder = undefined;
            closing = undefined;
            closed = false;
        },
    };
}
