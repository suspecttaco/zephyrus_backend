import { createHash, randomBytes } from "node:crypto";
import { GOOGLE_FLOW_TTL_SECONDS, sealGoogleFlow } from "../../google-flow-state.js";
import { googleRedirectUri } from "../../google-identity-provider.js";
import type { GoogleIdentityProvider } from "../../google-identity-provider.js";

export interface StartGoogleFlowDependencies {
    provider: GoogleIdentityProvider;
    stateKey: Buffer;
    publicUrl: string;
    now: () => Date;
}

const secret = (): string => randomBytes(32).toString("base64url");

export class StartGoogleFlow {
    constructor(private readonly deps: StartGoogleFlowDependencies) {}

    execute(): { authorizationUrl: string; sealedFlow: string } {
        const { provider, stateKey, publicUrl, now } = this.deps;
        const state = secret();
        const nonce = secret();
        const codeVerifier = secret();
        const authorizationUrl = provider.authorizationUrl({
            state,
            nonce,
            codeChallenge: createHash("sha256").update(codeVerifier).digest("base64url"),
            redirectUri: googleRedirectUri(publicUrl),
        });
        const exp = Math.floor(now().getTime() / 1000) + GOOGLE_FLOW_TTL_SECONDS;
        const sealedFlow = sealGoogleFlow(stateKey, { state, nonce, codeVerifier, intent: "login", exp });
        return { authorizationUrl, sealedFlow };
    }
}
