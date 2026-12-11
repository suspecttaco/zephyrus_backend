import { RefreshRevocationReason } from "../../../domain/entities/refresh-session.js";
import { hashRefreshToken } from "../../../domain/refresh-token.js";
import type { IRefreshSessionRepository } from "../../../domain/repositories/refresh-session-repository.js";
import type { AccessTokenRef, SessionRevoker } from "../../session-revoker.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export interface RevokeSessionInput {
    refreshToken: string;
    // Con dueño, un token de otro usuario se ignora: el logout nunca toca sesiones ajenas.
    ownerUserId?: string;
}

export class RevokeSession {
    constructor(
        private readonly sessions: Pick<IRefreshSessionRepository, "findByHashForUpdate">,
        private readonly revoker: SessionRevoker,
        private readonly unitOfWork: UnitOfWork,
    ) {}

    async execute({ refreshToken, ownerUserId }: RevokeSessionInput): Promise<void> {
        const toBlacklist: AccessTokenRef[] = [];
        await this.unitOfWork.run(async () => {
            toBlacklist.length = 0;
            const session = await this.sessions.findByHashForUpdate(hashRefreshToken(refreshToken));
            if (!session || (ownerUserId !== undefined && session.userId !== ownerUserId)) return;
            toBlacklist.push(...(await this.revoker.revokeFamily(session.familyId, RefreshRevocationReason.LOGOUT)));
        });
        await this.revoker.blacklist(toBlacklist);
    }
}
