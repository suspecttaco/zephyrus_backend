import type { RefreshRevocationReason, RefreshSession } from "../domain/entities/refresh-session.js";
import type { IRefreshSessionRepository } from "../domain/repositories/refresh-session-repository.js";
import { log } from "./logging/logger.js";
import type { TokenRevocationStore } from "./token-revocation-store.js";

export interface AccessTokenRef {
    tokenId: string;
    expiresAt: Date;
}

export class SessionRevoker {
    constructor(
        private readonly sessions: Pick<
            IRefreshSessionRepository,
            "latestOfFamily" | "revokeFamily" | "revokeAllForUser"
        >,
        private readonly revocations: Pick<TokenRevocationStore, "revoke">,
        private readonly graceMs: number,
        private readonly now: () => Date,
        private readonly onAccessRevoked?: (tokenId: string) => void,
    ) {}

    // Parte transaccional: marca las filas y devuelve el último access token de la familia para vetarlo tras confirmar.
    async revokeFamily(familyId: string, reason: RefreshRevocationReason): Promise<AccessTokenRef[]> {
        const latest = await this.sessions.latestOfFamily(familyId);
        await this.sessions.revokeFamily(familyId, reason, this.now());
        return latest ? [accessOf(latest)] : [];
    }

    async revokeAllForUser(userId: string, reason: RefreshRevocationReason): Promise<AccessTokenRef[]> {
        const latest = await this.sessions.revokeAllForUser(userId, reason, this.now());
        return latest.map(accessOf);
    }

    // Va fuera de la transacción: la lista negra puede ser Redis y no debe retener la fila ni deshacer la revocación.
    async blacklist(tokens: readonly AccessTokenRef[]): Promise<void> {
        const now = this.now().getTime();
        for (const { tokenId, expiresAt } of tokens) {
            const ttlMs = expiresAt.getTime() - now + this.graceMs;
            if (expiresAt.getTime() <= now || ttlMs <= 0) continue;
            try {
                await this.revocations.revoke(tokenId, ttlMs);
            } catch {
                log.warn("token_revocation_unavailable", { operation: "session_revoke", reason: "error" });
            }
            try {
                this.onAccessRevoked?.(tokenId);
            } catch {
                log.warn("token_revocation_unavailable", { operation: "session_disconnect", reason: "error" });
            }
        }
    }
}

function accessOf(session: RefreshSession): AccessTokenRef {
    return { tokenId: session.accessTokenId, expiresAt: session.accessExpiresAt };
}
