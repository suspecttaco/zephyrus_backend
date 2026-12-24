import { randomUUID } from "node:crypto";
import { MemoryLoginAttemptStore } from "../../src/application/memory-login-attempt-store.js";
import type { TokenRevocationStore } from "../../src/application/token-revocation-store.js";
import { MemoryTokenRevocationStore } from "../../src/application/memory-token-revocation-store.js";
import { RefreshThrottle } from "../../src/application/refresh-throttle.js";
import { DEFAULT_REFRESH_RATE_LIMIT_CONFIG, DEFAULT_SESSION_CONFIG } from "../../src/application/session-config.js";
import type { RefreshRateLimitConfig, SessionConfig } from "../../src/application/session-config.js";
import { SessionIssuer } from "../../src/application/session-issuer.js";
import { SessionRevoker } from "../../src/application/session-revoker.js";
import { PurgeExpiredRefreshSessions } from "../../src/application/use-cases/auth/purge-expired-sessions.js";
import { RefreshAuthSession } from "../../src/application/use-cases/auth/refresh-session.js";
import { RevokeSession } from "../../src/application/use-cases/auth/revoke-session.js";
import type { RefreshSession } from "../../src/domain/entities/refresh-session.js";
import { hashRefreshToken } from "../../src/domain/refresh-token.js";
import { User } from "../../src/domain/entities/user.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { sequentialTokens, sessionClock } from "./session-clock.js";
import { testJwtConfig } from "./auth-support.js";

export interface SessionWorldOptions {
    config?: Partial<SessionConfig>;
    rateLimit?: Partial<RefreshRateLimitConfig>;
    accessSeconds?: number;
    revocations?: (inner: MemoryTokenRevocationStore) => TokenRevocationStore;
}

export function sessionWorld(options: SessionWorldOptions = {}) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const clock = sessionClock();
    const config: SessionConfig = { ...DEFAULT_SESSION_CONFIG, ...options.config };
    const tokens = createJwtTokenService(testJwtConfig({ expiresInSeconds: options.accessSeconds ?? 3600 }), {
        now: clock.now,
    });
    const revocations = new MemoryTokenRevocationStore(() => clock.now().getTime());
    const revocationPort = options.revocations ? options.revocations(revocations) : revocations;
    const disconnected: string[] = [];
    const revoker = new SessionRevoker(repos.refreshSessionRepository, revocationPort, 5000, clock.now, (tokenId) =>
        disconnected.push(tokenId),
    );
    const generate = sequentialTokens();
    const attempts = new MemoryLoginAttemptStore(() => clock.now().getTime());
    const throttle = new RefreshThrottle(attempts, { ...DEFAULT_REFRESH_RATE_LIMIT_CONFIG, ...options.rateLimit });
    const issuer = new SessionIssuer({
        sessions: repos.refreshSessionRepository,
        users: repos.userRepository,
        tokens,
        revoker,
        config,
        unitOfWork: repos.unitOfWork,
        now: clock.now,
        generate,
    });
    const refresh = new RefreshAuthSession({
        sessions: repos.refreshSessionRepository,
        users: repos.userRepository,
        tokens,
        revoker,
        throttle,
        config,
        unitOfWork: repos.unitOfWork,
        now: clock.now,
        generate,
    });
    const revoke = new RevokeSession(repos.refreshSessionRepository, revoker, repos.unitOfWork);
    const purge = new PurgeExpiredRefreshSessions(repos.refreshSessionRepository, clock.now);

    async function addUser(email = `${randomUUID()}@example.test`): Promise<User> {
        const user = User.create({ id: randomUUID(), email, passwordHash: "x", name: "Sesion" });
        await repos.userRepository.save(user);
        return user;
    }

    async function rowOf(token: string): Promise<RefreshSession> {
        const row = await repos.refreshSessionRepository.findByHashForUpdate(hashRefreshToken(token));
        if (!row) throw new Error("refresh session row not found");
        return row;
    }

    return {
        rowOf,
        repos,
        clock,
        tokens,
        revocations,
        disconnected,
        revoker,
        issuer,
        refresh,
        revoke,
        purge,
        throttle,
        attempts,
        addUser,
        config,
    };
}

export type SessionWorld = ReturnType<typeof sessionWorld>;
