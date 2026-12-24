import type { User } from "../domain/entities/user.js";
import type { AccountEmailDispatcher } from "./account-email.js";
import type { AccountEmailThrottle } from "./account-email-throttle.js";
import { log } from "./logging/logger.js";
import type { SecurityAuditRecorder } from "./security-audit-recorder.js";

// Envío automático tras un alta o un cambio de correo: el exceso solo omite el correo, nunca cambia la respuesta.
export class VerificationSender {
    constructor(
        private readonly dispatcher: AccountEmailDispatcher,
        private readonly throttle: AccountEmailThrottle,
        private readonly audit: SecurityAuditRecorder,
    ) {}

    async request(user: User, ip: string, ipAddress: string | null): Promise<void> {
        const email = user.email.toString();
        if ((await this.throttle.consume("verify", email, ip)) > 0) {
            log.warn("account_email_throttled", { kind: "verify_email" });
            await this.audit.record({ action: "auth.account_email_throttled", ipAddress, identifier: email });
            return;
        }
        await this.dispatcher.dispatch({ kind: "verify_email", userId: user.id });
    }
}
