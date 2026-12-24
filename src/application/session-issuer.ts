import { randomUUID } from "node:crypto";
import type { User } from "../domain/entities/user.js";
import { RefreshRevocationReason, RefreshSession } from "../domain/entities/refresh-session.js";
import { UnauthenticatedError } from "../domain/errors.js";
import { generateRefreshToken, hashRefreshToken } from "../domain/refresh-token.js";
import type { IRefreshSessionRepository } from "../domain/repositories/refresh-session-repository.js";
import type { IUserRepository } from "../domain/repositories/user-repository.js";
import type { SessionConfig } from "./session-config.js";
import type { AccessTokenRef, SessionRevoker } from "./session-revoker.js";
import type { IssuedToken, TokenService } from "./token-service.js";
import type { UnitOfWork } from "./unit-of-work.js";

export const OPPORTUNISTIC_PURGE_LIMIT = 50;

export interface IssuedSession {
    access: IssuedToken;
    refreshToken: string;
    refreshExpiresIn: number;
}

export function secondsUntil(target: Date, now: Date): number {
    return Math.max(0, Math.ceil((target.getTime() - now.getTime()) / 1000));
}

export interface SessionIssuerDependencies {
    sessions: IRefreshSessionRepository;
    users: IUserRepository;
    tokens: TokenService;
    revoker: SessionRevoker;
    config: SessionConfig;
    unitOfWork: UnitOfWork;
    now: () => Date;
    generate?: () => string;
}

export class SessionIssuer {
    private readonly generate: () => string;

    constructor(private readonly deps: SessionIssuerDependencies) {
        this.generate = deps.generate ?? generateRefreshToken;
    }

    async issue(user: User): Promise<IssuedSession> {
        const { sessions, users, tokens, revoker, config, unitOfWork, now } = this.deps;
        const evicted: AccessTokenRef[] = [];
        const issued = await unitOfWork.run(async () => {
            evicted.length = 0;
            // El usuario pudo autenticarse antes de un cambio de contraseña confirmado mientras tanto; se compara la
            // fecha y no el hash para que el rehash no provoque rechazos.
            const current = await users.findByIdForUpdate(user.id);
            if (current?.credentialsChangedAt?.getTime() !== user.credentialsChangedAt?.getTime() || !current) {
                throw new UnauthenticatedError("unauthenticated");
            }
            const at = now();
            await sessions.deleteExpired(at, OPPORTUNISTIC_PURGE_LIMIT, user.id);
            const families = await sessions.activeFamilies(user.id, at);
            const excess = families.length - (config.maxSessionsPerUser - 1);
            for (const family of families.slice(0, Math.max(0, excess))) {
                evicted.push(...(await revoker.revokeFamily(family.familyId, RefreshRevocationReason.EVICTED)));
            }
            const access = await tokens.sign(user.id);
            const refreshToken = this.generate();
            const session = RefreshSession.open(
                {
                    id: randomUUID(),
                    familyId: randomUUID(),
                    userId: user.id,
                    tokenHash: hashRefreshToken(refreshToken),
                    accessTokenId: access.tokenId,
                    accessExpiresAt: access.expiresAt,
                },
                config,
                at,
            );
            await sessions.insert(session);
            return { access, refreshToken, refreshExpiresIn: secondsUntil(session.expiresAt, at) };
        });
        await revoker.blacklist(evicted);
        return issued;
    }
}
