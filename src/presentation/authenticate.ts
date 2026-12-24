import type { Request, RequestHandler } from "express";
import type { AuthenticatedContext } from "../application/request-context.js";
import type { TokenRevocationStore } from "../application/token-revocation-store.js";
import type { TokenService } from "../application/token-service.js";
import { UnauthenticatedError } from "../domain/errors.js";
import type { User } from "../domain/entities/user.js";
import type { IUserRepository } from "../domain/repositories/user-repository.js";

const MAX_HEADER_LENGTH = 1024 + 64;
const BEARER_HEADER = /^bearer +([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i;

const MAX_IP_LENGTH = 45;
const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

export function normalizeIp(raw: string | undefined): string | null {
    if (!raw) return null;
    const mapped = IPV4_MAPPED.exec(raw);
    const ip = (mapped ? mapped[1] : raw).slice(0, MAX_IP_LENGTH);
    return ip === "" ? null : ip;
}

const LOGOUT_PATH = "/api/v1/auth/logout";

const contexts = new WeakMap<Request, AuthenticatedContext>();
const sessions = new WeakMap<Request, AuthenticatedSession>();

export interface AuthenticatedSession {
    tokenId: string;
    expiresAt: Date;
}

export interface AuthenticateDependencies {
    tokenService: TokenService;
    userRepository: Pick<IUserRepository, "findById">;
    revocations: Pick<TokenRevocationStore, "isRevoked">;
}

export function extractBearerToken(req: Pick<Request, "headersDistinct">): string {
    // headers.authorization descarta los duplicados; headersDistinct los conserva y se rechazan.
    const values = req.headersDistinct.authorization;
    if (values?.length !== 1) throw new UnauthenticatedError("unauthenticated");
    const [value] = values;
    if (value.length > MAX_HEADER_LENGTH) throw new UnauthenticatedError("unauthenticated");
    const match = BEARER_HEADER.exec(value);
    if (!match) throw new UnauthenticatedError("unauthenticated");
    return match[1];
}

// Solo el cierre de sesion omite la lista negra: repetirlo con un token ya revocado sigue dando 204.
// Cualquier variante que no coincida falla cerrado (401), nunca omite la lista en otra ruta.
function isLogoutRequest(req: Pick<Request, "method" | "originalUrl">): boolean {
    if (req.method !== "POST") return false;
    const path = req.originalUrl.split("?", 1)[0].replace(/\/+$/, "").toLowerCase();
    return path === LOGOUT_PATH;
}

export interface AuthenticatedToken {
    user: User;
    tokenId: string;
    expiresAt: Date;
}

// iat solo tiene segundos: el segundo del propio cambio lo cubre la lista negra, no esta comparación.
function issuedBeforeCredentialChange(issuedAt: Date, user: User): boolean {
    if (!user.credentialsChangedAt) return false;
    return issuedAt.getTime() < Math.floor(user.credentialsChangedAt.getTime() / 1000) * 1000;
}

// Criterio único de HTTP y WebSocket: firma, expiración, lista negra, usuario existente y credenciales vigentes.
export function createTokenAuthenticator({
    tokenService,
    userRepository,
    revocations,
}: AuthenticateDependencies): (token: string, options?: { skipRevocation?: boolean }) => Promise<AuthenticatedToken> {
    return async (token, options = {}) => {
        const { subject, tokenId, issuedAt, expiresAt } = await tokenService.verify(token);
        if (!options.skipRevocation && (await revocations.isRevoked(tokenId))) {
            throw new UnauthenticatedError("unauthenticated");
        }
        const user = await userRepository.findById(subject);
        if (!user || user.isDeleted() || issuedBeforeCredentialChange(issuedAt, user)) {
            throw new UnauthenticatedError("unauthenticated");
        }
        return { user, tokenId, expiresAt };
    };
}

export function createAuthenticate(dependencies: AuthenticateDependencies): RequestHandler {
    const authenticateToken = createTokenAuthenticator(dependencies);
    return async (req, _res, next) => {
        try {
            const token = extractBearerToken(req);
            const { user, tokenId, expiresAt } = await authenticateToken(token, {
                skipRevocation: isLogoutRequest(req),
            });
            contexts.set(req, Object.freeze({ ownerUserId: user.id, role: user.role, ipAddress: normalizeIp(req.ip) }));
            sessions.set(req, Object.freeze({ tokenId, expiresAt }));
            next();
        } catch (error) {
            next(error);
        }
    };
}

export function getAuthenticatedContext(req: Request): AuthenticatedContext {
    const context = contexts.get(req);
    if (!context) throw new UnauthenticatedError("unauthenticated");
    return context;
}

export function peekAuthenticatedContext(req: Request): AuthenticatedContext | undefined {
    return contexts.get(req);
}

export function getAuthenticatedSession(req: Request): AuthenticatedSession {
    const session = sessions.get(req);
    if (!session) throw new UnauthenticatedError("unauthenticated");
    return session;
}
