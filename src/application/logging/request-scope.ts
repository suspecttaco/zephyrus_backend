import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestScope {
    requestId: string;
}

export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

const storage = new AsyncLocalStorage<RequestScope>();

export function runInRequestScope<T>(scope: RequestScope, fn: () => T): T {
    return storage.run(scope, fn);
}

export function currentRequestId(): string | undefined {
    return storage.getStore()?.requestId;
}
