import type { RefreshRevocationReason } from "../domain/entities/refresh-session.js";
import type { User } from "../domain/entities/user.js";
import { AccountTokenPurpose } from "../domain/entities/account-token.js";
import type { IAccountTokenRepository } from "../domain/repositories/account-token-repository.js";
import type { IUserRepository } from "../domain/repositories/user-repository.js";
import type { AccessTokenRef, SessionRevoker } from "./session-revoker.js";

export interface CredentialChangeDependencies {
    users: IUserRepository;
    accountTokens: IAccountTokenRepository;
    revoker: SessionRevoker;
}

// Debe correr dentro de la unidad de trabajo del llamador; los access tokens devueltos se vetan tras confirmar.
export async function storeNewCredentials(
    deps: CredentialChangeDependencies,
    updated: User,
    reason: RefreshRevocationReason,
    at: Date,
): Promise<AccessTokenRef[]> {
    await deps.users.save(updated);
    const revoked = await deps.revoker.revokeAllForUser(updated.id, reason);
    await deps.accountTokens.invalidate(updated.id, at, AccountTokenPurpose.RESET_PASSWORD);
    return revoked;
}
