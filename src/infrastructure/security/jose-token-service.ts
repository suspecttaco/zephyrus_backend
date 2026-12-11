import { randomUUID } from "node:crypto";
import { SignJWT, errors, jwtVerify } from "jose";
import type { IssuedToken, TokenService, VerifiedToken } from "../../application/token-service.js";
import { DomainValidationError, UnauthenticatedError } from "../../domain/errors.js";
import { JWT_LIMITS } from "./jwt-config.js";
import type { JwtConfig, Secret } from "./jwt-config.js";

export const MAX_TOKEN_LENGTH = 1024;
export const ISSUER = "zephyrus";
export const AUDIENCE = "zephyrus-api";
export const TOKEN_TYPE = "at+jwt";

const ALGORITHM = "HS256";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// jose acepta firmas no canónicas: los dos últimos bits de relleno del carácter 43 deben ser cero.
const TOKEN_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

function unauthenticated(): UnauthenticatedError {
    return new UnauthenticatedError("unauthenticated");
}

function isUuid(value: unknown): value is string {
    return typeof value === "string" && UUID_PATTERN.test(value);
}

function isInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value);
}

interface Verified {
    payload: Record<string, unknown>;
    header: Record<string, unknown>;
}

async function verifyWith(
    token: string,
    secret: Secret,
    config: JwtConfig,
    now: Date,
): Promise<Verified | "signature-mismatch"> {
    try {
        const { payload, protectedHeader } = await jwtVerify(token, secret.bytes(), {
            algorithms: [ALGORITHM],
            typ: TOKEN_TYPE,
            issuer: ISSUER,
            audience: AUDIENCE,
            clockTolerance: config.clockToleranceSeconds,
            currentDate: now,
            requiredClaims: ["sub", "iat", "exp", "jti"],
        });
        return { payload: payload, header: protectedHeader };
    } catch (error) {
        if (error instanceof errors.JWSSignatureVerificationFailed) return "signature-mismatch";
        // Los errores de claims de jose llevan el payload completo: nunca se propagan.
        if (error instanceof errors.JOSEError) throw unauthenticated();
        throw error;
    }
}

function toVerifiedToken({ payload, header }: Verified, config: JwtConfig, now: Date): VerifiedToken {
    const headerKeys = Object.keys(header).sort();
    if (headerKeys.length !== 2 || headerKeys[0] !== "alg" || headerKeys[1] !== "typ") throw unauthenticated();
    if (header.alg !== ALGORITHM || header.typ !== TOKEN_TYPE) throw unauthenticated();

    const { sub, jti, iat, exp, iss, aud } = payload;
    if (iss !== ISSUER || aud !== AUDIENCE) throw unauthenticated();
    if (!isUuid(sub) || !isUuid(jti)) throw unauthenticated();
    if (!isInteger(iat) || !isInteger(exp)) throw unauthenticated();
    if (exp <= iat || exp - iat > JWT_LIMITS.expiresInSeconds.max) throw unauthenticated();
    if (iat > now.getTime() / 1000 + config.clockToleranceSeconds) throw unauthenticated();

    return { subject: sub, tokenId: jti, issuedAt: new Date(iat * 1000), expiresAt: new Date(exp * 1000) };
}

export function createJwtTokenService(config: JwtConfig, options: { now?: () => Date } = {}): TokenService {
    const now = options.now ?? ((): Date => new Date());
    const keys = config.previousSecret ? [config.secret, config.previousSecret] : [config.secret];

    return {
        async sign(subject: string): Promise<IssuedToken> {
            if (!isUuid(subject)) throw new DomainValidationError("invalid subject");
            const issuedAt = Math.floor(now().getTime() / 1000);
            const expiresAt = issuedAt + config.expiresInSeconds;
            const tokenId = randomUUID();
            const accessToken = await new SignJWT({})
                .setProtectedHeader({ alg: ALGORITHM, typ: TOKEN_TYPE })
                .setSubject(subject)
                .setIssuer(ISSUER)
                .setAudience(AUDIENCE)
                .setIssuedAt(issuedAt)
                .setExpirationTime(expiresAt)
                .setJti(tokenId)
                .sign(config.secret.bytes());
            return {
                accessToken,
                tokenId,
                tokenType: "Bearer",
                expiresIn: config.expiresInSeconds,
                expiresAt: new Date(expiresAt * 1000),
            };
        },

        async verify(token: string): Promise<VerifiedToken> {
            if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
                throw unauthenticated();
            }
            if (!TOKEN_SHAPE.test(token)) throw unauthenticated();

            const current = now();
            for (const key of keys) {
                const result = await verifyWith(token, key, config, current);
                if (result !== "signature-mismatch") return toVerifiedToken(result, config, current);
            }
            throw unauthenticated();
        },
    };
}
