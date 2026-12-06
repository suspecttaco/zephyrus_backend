import { formatLogLine, writeLogLine } from "../../application/logging/logger.js";
import type { LogEvent, LogFields } from "../../application/logging/logger.js";
import type { TokenRevocationStore } from "../../application/token-revocation-store.js";

export interface FailOpenTokenRevocationStoreDeps {
    primary: TokenRevocationStore;
    local: TokenRevocationStore;
    isPrimaryUp: () => boolean;
    warn?: (line: string) => void;
    now?: () => Date;
}

type Reason = "down" | "timeout" | "error";

function reasonOf(error: unknown): Reason {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("not ready")) return "down";
    if (message.includes("timed out")) return "timeout";
    return "error";
}

export class FailOpenTokenRevocationStore implements TokenRevocationStore {
    private degraded = false;
    private checkReported = false;
    private readonly warn: (line: string) => void;
    private readonly now: () => Date;

    constructor(private readonly deps: FailOpenTokenRevocationStoreDeps) {
        this.warn =
            deps.warn ??
            ((line: string) => {
                writeLogLine("warn", line);
            });
        this.now = deps.now ?? (() => new Date());
    }

    async isRevoked(tokenId: string): Promise<boolean> {
        if (await this.deps.local.isRevoked(tokenId)) return true;
        if (!this.deps.isPrimaryUp()) {
            this.degradeOnce("down");
            return false;
        }
        try {
            const revoked = await this.deps.primary.isRevoked(tokenId);
            this.recover();
            return revoked;
        } catch (error) {
            this.degradeOnce(reasonOf(error));
            return false;
        }
    }

    async revoke(tokenId: string, ttlMs: number): Promise<void> {
        let reason: Reason = "down";
        if (this.deps.isPrimaryUp()) {
            try {
                await this.deps.primary.revoke(tokenId, ttlMs);
                this.recover();
                return;
            } catch (error) {
                reason = reasonOf(error);
            }
        }
        this.degraded = true;
        await this.deps.local.revoke(tokenId, ttlMs);
        this.log("token_revocation_unavailable", { operation: "revoke", reason });
    }

    private degradeOnce(reason: Reason): void {
        this.degraded = true;
        if (this.checkReported) return;
        this.checkReported = true;
        this.log("token_revocation_unavailable", { operation: "check", reason });
    }

    private recover(): void {
        if (!this.degraded) return;
        this.degraded = false;
        this.checkReported = false;
        this.log("token_revocation_recovered", {});
    }

    private log(event: LogEvent, fields: LogFields): void {
        this.warn(formatLogLine("warn", event, fields, this.now()));
    }
}
