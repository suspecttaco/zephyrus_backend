import { openGoogleFlow, sameState } from "./google-flow-state.js";
import type { GoogleFlowState } from "./google-flow-state.js";
import type { RequestOrigin } from "./current-password-guard.js";
import { GoogleIdentityError, googleRedirectUri } from "./google-identity-provider.js";
import type { GoogleIdentity, GoogleIdentityProvider } from "./google-identity-provider.js";
import type { GoogleReturnThrottle } from "./google-return-throttle.js";
import { log } from "./logging/logger.js";

const CODE_MAX_LENGTH = 2048;

export type GoogleReturnRejection = "cancelado" | "google_fallo" | "correo_no_verificado" | "demasiados_intentos";

export interface GoogleReturn extends RequestOrigin {
    sealedFlow: string | undefined;
    state: unknown;
    code: unknown;
    error: unknown;
}

export type GoogleReturnResult =
    | { kind: "rejected"; code: GoogleReturnRejection; identifier?: string }
    | { kind: "identity"; identity: GoogleIdentity };

export interface GoogleReturnDependencies {
    provider: GoogleIdentityProvider;
    stateKey: Buffer;
    publicUrl: string;
    throttle: GoogleReturnThrottle;
    now: () => Date;
}

// Lo común a entrar y vincular: hasta que no hay identidad verificada, los dos retornos se tratan igual.
export class GoogleReturnReader {
    constructor(private readonly deps: GoogleReturnDependencies) {}

    open(input: GoogleReturn): GoogleFlowState | null {
        if (input.sealedFlow === undefined || typeof input.state !== "string") return null;
        const flow = openGoogleFlow(this.deps.stateKey, input.sealedFlow, this.deps.now());
        return flow && sameState(flow.state, input.state) ? flow : null;
    }

    async read(flow: GoogleFlowState, input: GoogleReturn): Promise<GoogleReturnResult> {
        if (!(await this.deps.throttle.allow(input.ip))) return { kind: "rejected", code: "demasiados_intentos" };
        if (input.error === "access_denied") return { kind: "rejected", code: "cancelado" };
        const { code } = input;
        if (input.error !== undefined || typeof code !== "string" || !code || code.length > CODE_MAX_LENGTH) {
            return { kind: "rejected", code: "google_fallo" };
        }
        let identity: GoogleIdentity;
        try {
            identity = await this.deps.provider.exchange({
                code,
                codeVerifier: flow.codeVerifier,
                nonce: flow.nonce,
                redirectUri: googleRedirectUri(this.deps.publicUrl),
            });
        } catch (error) {
            if (!(error instanceof GoogleIdentityError)) throw error;
            log.warn("google_sign_in_failed", { stage: error.stage });
            return { kind: "rejected", code: "google_fallo" };
        }
        if (!identity.emailVerified) {
            return { kind: "rejected", code: "correo_no_verificado", identifier: identity.email };
        }
        return { kind: "identity", identity };
    }
}
