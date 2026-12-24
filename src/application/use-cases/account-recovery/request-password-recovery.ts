import { randomUUID } from "node:crypto";
import { TooManyAttemptsError } from "../../../domain/errors.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AccountEmailDispatcher } from "../../account-email.js";
import type { AccountEmailThrottle } from "../../account-email-throttle.js";
import type { RequestOrigin } from "../../current-password-guard.js";
import type { SecurityAuditRecorder } from "../../security-audit-recorder.js";

export class RequestPasswordRecovery {
    constructor(
        private readonly users: IUserRepository,
        private readonly dispatcher: AccountEmailDispatcher,
        private readonly throttle: AccountEmailThrottle,
        private readonly audit: SecurityAuditRecorder,
    ) {}

    async execute(input: RequestOrigin & { email: string }): Promise<void> {
        const { email, ipAddress } = input;
        const retryAfter = await this.throttle.consume("reset", email, input.ip);
        if (retryAfter > 0) {
            await this.audit.record({ action: "auth.account_email_throttled", ipAddress, identifier: email });
            throw new TooManyAttemptsError(retryAfter);
        }
        const user = await this.users.findByEmail(email);
        // Se encola también para un correo desconocido: mismo trabajo en ambos casos y ningún correo en la cola.
        await this.dispatcher.dispatch({ kind: "reset_password", userId: user?.id ?? randomUUID() });
        await this.audit.record({ action: "auth.password_reset_requested", ipAddress, identifier: email });
    }
}
