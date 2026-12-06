import { lineLogger } from "../../application/logging/logger.js";
import type { Logger } from "../../application/logging/logger.js";
import type { AttemptWindow, LoginAttemptStore } from "../../application/login-attempt-store.js";

export interface FallbackLoginAttemptStoreDeps {
    primary: LoginAttemptStore;
    fallback: LoginAttemptStore;
    isPrimaryUp: () => boolean;
    warn?: (message: string) => void;
}

export class FallbackLoginAttemptStore implements LoginAttemptStore {
    private degraded = false;
    private readonly logger: Logger;

    constructor(private readonly deps: FallbackLoginAttemptStoreDeps) {
        this.logger = lineLogger(deps.warn);
    }

    read(key: string): Promise<AttemptWindow> {
        return this.run((store) => store.read(key));
    }

    increment(key: string, windowMs: number): Promise<AttemptWindow> {
        return this.run((store) => store.increment(key, windowMs));
    }

    remove(key: string): Promise<void> {
        return this.run((store) => store.remove(key));
    }

    private async run<T>(operation: (store: LoginAttemptStore) => Promise<T>): Promise<T> {
        if (this.deps.isPrimaryUp()) {
            try {
                const result = await operation(this.deps.primary);
                this.recover();
                return result;
            } catch {
                this.degrade();
            }
        } else {
            this.degrade();
        }
        return operation(this.deps.fallback);
    }

    private degrade(): void {
        if (this.degraded) return;
        this.degraded = true;
        this.logger.warn("login_store_fallback", { state: "degraded" });
    }

    private recover(): void {
        if (!this.degraded) return;
        this.degraded = false;
        this.logger.info("login_store_fallback", { state: "recovered" });
    }
}
