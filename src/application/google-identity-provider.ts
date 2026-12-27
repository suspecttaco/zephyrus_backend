export interface GoogleIdentity {
    subject: string;
    email: string;
    emailVerified: boolean;
    name: string | null;
    hostedDomain: string | null;
}

export type GoogleFailureStage = "token_endpoint" | "id_token" | "claims";

// Solo la etapa: ni códigos, ni tokens, ni texto de Google pueden acabar en un log.
export class GoogleIdentityError extends Error {
    constructor(readonly stage: GoogleFailureStage) {
        super(`google sign in failed at ${stage}`);
        this.name = "GoogleIdentityError";
    }
}

export interface GoogleIdentityProvider {
    authorizationUrl(input: { state: string; nonce: string; codeChallenge: string; redirectUri: string }): string;
    exchange(input: {
        code: string;
        codeVerifier: string;
        redirectUri: string;
        nonce: string;
    }): Promise<GoogleIdentity>;
}

export function googleRedirectUri(publicUrl: string): string {
    return `${publicUrl}/api/v1/auth/google/callback`;
}
