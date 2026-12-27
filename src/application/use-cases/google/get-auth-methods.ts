import { UnauthenticatedError } from "../../../domain/errors.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { ChangeCodeGuard } from "../../change-code-guard.js";

export interface AuthMethods {
    hasPassword: boolean;
    codeRequired: boolean;
    google: { email: string; linkedAt: string } | null;
}

export class GetAuthMethods {
    constructor(
        private readonly users: Pick<IUserRepository, "findById">,
        private readonly codes: ChangeCodeGuard,
    ) {}

    async execute(input: { userId: string }): Promise<AuthMethods> {
        const user = await this.users.findById(input.userId);
        if (!user) throw new UnauthenticatedError("unauthenticated");
        const { google } = user;
        return {
            hasPassword: user.hasPassword(),
            codeRequired: this.codes.required,
            google: google ? { email: google.email, linkedAt: google.linkedAt.toISOString() } : null,
        };
    }
}
