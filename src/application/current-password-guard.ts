import type { User } from "../domain/entities/user.js";
import { AccountRejectedError } from "../domain/errors.js";
import type { LoginThrottle } from "./login-throttle.js";
import type { PasswordHasher } from "./password-hasher.js";
import type { SecurityAuditRecorder } from "./security-audit-recorder.js";

export interface RequestOrigin {
    // Clave de los límites; ipAddress es la misma dirección ya normalizada para la auditoría.
    ip: string;
    ipAddress: string | null;
}

export class CurrentPasswordGuard {
    constructor(
        private readonly hasher: PasswordHasher,
        private readonly throttle: LoginThrottle,
        private readonly audit: SecurityAuditRecorder,
    ) {}

    // Responde 422 y no 401: la sesión es válida y el cliente no debe cerrarla.
    async assert(user: User, password: string | undefined, origin: RequestOrigin): Promise<void> {
        if (password === undefined) throw new AccountRejectedError("current_password_required");
        const email = user.email.toString();
        try {
            await this.throttle.assertAllowed(email, origin.ip);
        } catch (error) {
            await this.audit.record({
                action: "auth.login_throttled",
                ipAddress: origin.ipAddress,
                identifier: email,
            });
            throw error;
        }
        if (user.passwordHash === null || !(await this.hasher.verify(password, user.passwordHash))) {
            await this.throttle.recordFailure(email, origin.ip);
            await this.audit.record({
                action: "auth.password_change_failed",
                ipAddress: origin.ipAddress,
                actorId: user.id,
            });
            throw new AccountRejectedError("current_password_incorrect");
        }
        await this.throttle.reset(email, origin.ip);
    }
}
