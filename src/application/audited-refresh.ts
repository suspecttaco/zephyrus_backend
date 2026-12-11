import { TooManyAttemptsError } from "../domain/errors.js";
import type { SecurityAuditRecorder } from "./security-audit-recorder.js";
import type { RefreshAuthSession, RefreshInput, RefreshOutcome } from "./use-cases/auth/refresh-session.js";

export interface AuditedRefreshInput extends RefreshInput {
    ipAddress: string | null;
}

export class AuditedRefresh {
    constructor(
        private readonly inner: Pick<RefreshAuthSession, "execute">,
        private readonly recorder: SecurityAuditRecorder,
    ) {}

    async execute(input: AuditedRefreshInput): Promise<RefreshOutcome> {
        let outcome: RefreshOutcome;
        try {
            outcome = await this.inner.execute({ refreshToken: input.refreshToken, ip: input.ip });
        } catch (error) {
            if (error instanceof TooManyAttemptsError) {
                await this.recorder.record({ action: "auth.refresh_throttled", ipAddress: input.ipAddress });
            }
            throw error;
        }
        if (outcome.kind === "denied" && outcome.reason === "reuse" && outcome.ownerId !== null) {
            await this.recorder.record({
                action: "auth.refresh_reuse_detected",
                ipAddress: input.ipAddress,
                actorId: outcome.ownerId,
            });
        }
        return outcome;
    }
}
