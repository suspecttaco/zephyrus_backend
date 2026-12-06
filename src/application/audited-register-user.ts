import type { User } from "../domain/entities/user.js";
import { EmailAlreadyRegisteredError } from "../domain/errors.js";
import type { SecurityAuditRecorder } from "./security-audit-recorder.js";
import type { RegisterUser } from "./use-cases/register-user.js";

type RegisterInput = Parameters<RegisterUser["execute"]>[0];

export class AuditedRegisterUser {
    constructor(
        private readonly inner: RegisterUser,
        private readonly recorder: SecurityAuditRecorder,
    ) {}

    async execute(input: RegisterInput & { ipAddress: string | null }): Promise<User> {
        const { ipAddress, ...registration } = input;
        let user: User;
        try {
            user = await this.inner.execute(registration);
        } catch (error) {
            if (error instanceof EmailAlreadyRegisteredError) {
                await this.recorder.record({ action: "auth.register_failed", ipAddress, identifier: input.email });
            }
            throw error;
        }
        await this.recorder.record({ action: "auth.register_succeeded", ipAddress, actorId: user.id });
        return user;
    }
}
