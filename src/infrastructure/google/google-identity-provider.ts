import { createRemoteJWKSet, jwtVerify } from "jose";
import type { JWTPayload } from "jose";
import { GoogleIdentityError } from "../../application/google-identity-provider.js";
import type { GoogleIdentity, GoogleIdentityProvider } from "../../application/google-identity-provider.js";
import type { GoogleConfig } from "./google-config.js";

const DEFAULT_TIMEOUT_MS = 10_000;
const CLOCK_TOLERANCE_SECONDS = 5;

export function createGoogleIdentityProvider(
    config: GoogleConfig,
    options: { timeoutMs?: number } = {},
): GoogleIdentityProvider {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const { clientId, endpoints } = config;
    const keys = createRemoteJWKSet(new URL(endpoints.certs), { timeoutDuration: timeoutMs });

    const requestIdToken = async (input: { code: string; codeVerifier: string; redirectUri: string }) => {
        try {
            const response = await fetch(endpoints.token, {
                method: "POST",
                redirect: "error",
                signal: AbortSignal.timeout(timeoutMs),
                body: new URLSearchParams({
                    grant_type: "authorization_code",
                    code: input.code,
                    code_verifier: input.codeVerifier,
                    redirect_uri: input.redirectUri,
                    client_id: clientId,
                    client_secret: new TextDecoder().decode(config.clientSecret.bytes()),
                }),
            });
            // El access token que acompaña se descarta: no se pide nada más a Google.
            const body = response.ok ? ((await response.json()) as { id_token?: unknown }) : {};
            if (typeof body.id_token === "string") return body.id_token;
        } catch {
            // El error de red o de formato no se propaga: podría arrastrar el cuerpo de la petición.
        }
        throw new GoogleIdentityError("token_endpoint");
    };

    const verify = async (idToken: string): Promise<JWTPayload> => {
        try {
            const { payload } = await jwtVerify(idToken, keys, {
                algorithms: ["RS256"],
                issuer: endpoints.issuers,
                audience: clientId,
                requiredClaims: ["exp", "sub"],
                clockTolerance: CLOCK_TOLERANCE_SECONDS,
            });
            return payload;
        } catch {
            throw new GoogleIdentityError("id_token");
        }
    };

    return {
        authorizationUrl({ state, nonce, codeChallenge, redirectUri }) {
            const url = new URL(endpoints.authorization);
            url.search = new URLSearchParams({
                response_type: "code",
                client_id: clientId,
                redirect_uri: redirectUri,
                scope: "openid email profile",
                prompt: "select_account",
                state,
                nonce,
                code_challenge: codeChallenge,
                code_challenge_method: "S256",
            }).toString();
            return url.href;
        },

        async exchange(input) {
            return identityOf(await verify(await requestIdToken(input)), clientId, input.nonce);
        },
    };
}

function identityOf(payload: JWTPayload, clientId: string, nonce: string): GoogleIdentity {
    const audiences = [payload.aud].flat();
    const { sub, email, name, hd, azp, email_verified: verified } = payload;
    if (
        audiences.some((audience) => audience !== clientId) ||
        (azp !== undefined && azp !== clientId) ||
        payload.nonce !== nonce ||
        typeof sub !== "string" ||
        !sub ||
        typeof email !== "string" ||
        !email
    ) {
        throw new GoogleIdentityError("claims");
    }
    return {
        subject: sub,
        email: email.trim().toLowerCase(),
        emailVerified: verified === true,
        name: typeof name === "string" ? name : null,
        hostedDomain: typeof hd === "string" && hd ? hd : null,
    };
}
