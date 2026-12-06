import { AsyncLocalStorage } from "node:async_hooks";

export type CacheOutcome = "HIT" | "MISS" | "BYPASS";

export interface CacheOutcomeRecorder {
    record(outcome: CacheOutcome): void;
}

interface RequestOutcome {
    outcome?: CacheOutcome;
}

export class RequestCacheOutcomes implements CacheOutcomeRecorder {
    private readonly storage = new AsyncLocalStorage<RequestOutcome>();

    run<T>(operation: (current: () => CacheOutcome | undefined) => T): T {
        const holder: RequestOutcome = {};
        return this.storage.run(holder, () => operation(() => holder.outcome));
    }

    record(outcome: CacheOutcome): void {
        const holder = this.storage.getStore();
        if (holder) holder.outcome = outcome;
    }
}
