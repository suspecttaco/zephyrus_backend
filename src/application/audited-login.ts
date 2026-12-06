import type { User } from "../domain/entities/user.js";
import { InvalidCredentialsError, TooManyAttemptsError } from "../domain/errors.js";
import type { SecurityAuditRecorder } from "./security-audit-recorder.js";
import type { AttemptGuardedLogin } from "./use-cases/attempt-guarded-login.js";

export interface AuditedLoginInput {
    email: string;
    password: string;
    ip: string;
    ipAddress: string | null;
}

export class AuditedLogin {
    constructor(
        private readonly inner: AttemptGuardedLogin,
        private readonly recorder: SecurityAuditRecorder,
    ) {}

    async execute(input: AuditedLoginInput): Promise<User> {
        let user: User;
        try {
            user = await this.inner.execute({ email: input.email, password: input.password, ip: input.ip });
        } catch (error) {
            if (error instanceof InvalidCredentialsError) {
                await this.recorder.record({
                    action: "auth.login_failed",
                    ipAddress: input.ipAddress,
                    reason: error.reason,
                    identifier: input.email,
                    actorId: error.userId,
                });
            } else if (error instanceof TooManyAttemptsError) {
                await this.recorder.record({
                    action: "auth.login_throttled",
                    ipAddress: input.ipAddress,
                    identifier: input.email,
                });
            }
            throw error;
        }
        await this.recorder.record({ action: "auth.login_succeeded", ipAddress: input.ipAddress, actorId: user.id });
        return user;
    }
}
