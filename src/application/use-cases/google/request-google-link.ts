import { AccountRejectedError, BusinessConflictError, UnauthenticatedError } from "../../../domain/errors.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { CurrentPasswordGuard, RequestOrigin } from "../../current-password-guard.js";
import type { StartGoogleFlow } from "./start-google-flow.js";

export interface RequestGoogleLinkDependencies {
    users: Pick<IUserRepository, "findById">;
    currentPassword: CurrentPasswordGuard;
    start: StartGoogleFlow;
}

export class RequestGoogleLink {
    constructor(private readonly deps: RequestGoogleLinkDependencies) {}

    async execute(
        input: RequestOrigin & { userId: string; tokenId: string; currentPassword: string },
    ): Promise<{ authorizationUrl: string; sealedFlow: string }> {
        const user = await this.deps.users.findById(input.userId);
        if (!user) throw new UnauthenticatedError("unauthenticated");
        if (!user.emailVerifiedAt) throw new AccountRejectedError("email_not_verified");
        // Antes que la contraseña: una cuenta creada con Google ya está vinculada y no tiene ninguna que dar.
        if (user.google) throw new BusinessConflictError("google is already linked");
        await this.deps.currentPassword.assert(user, input.currentPassword, input);
        return this.deps.start.execute({
            userId: user.id,
            tokenId: input.tokenId,
            credentialsChangedAt: user.credentialsChangedAt?.getTime() ?? null,
        });
    }
}
