import { randomUUID } from "node:crypto";
import type { User } from "../../../domain/entities/user.js";
import { RefreshRevocationReason } from "../../../domain/entities/refresh-session.js";
import { generateRefreshToken, hashRefreshToken } from "../../../domain/refresh-token.js";
import type { IRefreshSessionRepository } from "../../../domain/repositories/refresh-session-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { RefreshThrottle } from "../../refresh-throttle.js";
import type { SessionConfig } from "../../session-config.js";
import { OPPORTUNISTIC_PURGE_LIMIT, secondsUntil } from "../../session-issuer.js";
import type { IssuedSession } from "../../session-issuer.js";
import type { AccessTokenRef, SessionRevoker } from "../../session-revoker.js";
import type { TokenService } from "../../token-service.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export type RefreshDenial = "unknown" | "expired" | "revoked" | "reuse";

export type RefreshOutcome =
    | { kind: "ok"; user: User; session: IssuedSession }
    | { kind: "conflict" }
    | { kind: "denied"; reason: RefreshDenial; ownerId: string | null };

export interface RefreshInput {
    refreshToken: string;
    ip: string;
}

export interface RefreshSessionDependencies {
    sessions: IRefreshSessionRepository;
    users: Pick<IUserRepository, "findById">;
    tokens: TokenService;
    revoker: SessionRevoker;
    throttle: RefreshThrottle;
    config: SessionConfig;
    unitOfWork: UnitOfWork;
    now: () => Date;
    generate?: () => string;
}

export class RefreshAuthSession {
    private readonly generate: () => string;

    constructor(private readonly deps: RefreshSessionDependencies) {
        this.generate = deps.generate ?? generateRefreshToken;
    }

    async execute({ refreshToken, ip }: RefreshInput): Promise<RefreshOutcome> {
        const { throttle, revoker, unitOfWork } = this.deps;
        await throttle.assertAllowed(ip);
        const toBlacklist: AccessTokenRef[] = [];
        // Las denegaciones se devuelven, no se lanzan: lanzar revertiría la revocación de la familia por reuso.
        const outcome = await unitOfWork.run(() => this.rotate(hashRefreshToken(refreshToken), toBlacklist));
        if (outcome.kind === "denied") await throttle.recordFailure(ip);
        await revoker.blacklist(toBlacklist);
        return outcome;
    }

    private async rotate(tokenHash: string, toBlacklist: AccessTokenRef[]): Promise<RefreshOutcome> {
        const { sessions, users, tokens, revoker, config, now } = this.deps;
        toBlacklist.length = 0;
        const at = now();
        const session = await sessions.findByHashForUpdate(tokenHash);
        if (!session) return { kind: "denied", reason: "unknown", ownerId: null };
        const denied = (reason: RefreshDenial): RefreshOutcome => ({ kind: "denied", reason, ownerId: session.userId });
        if (session.isRevoked()) return denied("revoked");
        if (session.isExpired(at)) return denied("expired");
        if (session.isUsed()) {
            if (session.withinGrace(at, config.reuseGraceMs)) return { kind: "conflict" };
            toBlacklist.push(...(await revoker.revokeFamily(session.familyId, RefreshRevocationReason.REUSE)));
            return denied("reuse");
        }
        const user = await users.findById(session.userId);
        if (!user) return denied("unknown");

        await sessions.deleteExpired(at, OPPORTUNISTIC_PURGE_LIMIT, user.id);
        const access = await tokens.sign(user.id);
        const refreshToken = this.generate();
        const { child } = session.rotate(
            {
                id: randomUUID(),
                tokenHash: hashRefreshToken(refreshToken),
                accessTokenId: access.tokenId,
                accessExpiresAt: access.expiresAt,
            },
            config,
            at,
        );
        await sessions.markUsed(session.id, at);
        await sessions.insert(child);
        return {
            kind: "ok",
            user,
            session: { access, refreshToken, refreshExpiresIn: secondsUntil(child.expiresAt, at) },
        };
    }
}
