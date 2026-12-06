import { AsyncLocalStorage } from "node:async_hooks";

export interface TxState {
    dirty: Set<string>;
}

export class TxScope {
    private readonly storage = new AsyncLocalStorage<TxState>();

    current(): TxState | undefined {
        return this.storage.getStore();
    }

    run<T>(state: TxState, operation: () => Promise<T>): Promise<T> {
        return this.storage.run(state, operation);
    }
}
