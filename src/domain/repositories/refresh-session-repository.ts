import type { RefreshRevocationReason, RefreshSession } from "../entities/refresh-session.js";

export interface ActiveFamily {
    familyId: string;
    startedAt: Date;
}

export interface IRefreshSessionRepository {
    insert(session: RefreshSession): Promise<void>;
    // Bloquea la fila hasta cerrar la unidad de trabajo: serializa dos renovaciones del mismo token.
    findByHashForUpdate(tokenHash: string): Promise<RefreshSession | null>;
    // Solo si used_at sigue vacío; si no, BusinessConflictError.
    markUsed(id: string, usedAt: Date): Promise<void>;
    // La hoja de la cadena (la fila sin hijo), que es la que sostiene el último access token.
    latestOfFamily(familyId: string): Promise<RefreshSession | null>;
    revokeFamily(familyId: string, reason: RefreshRevocationReason, at: Date): Promise<void>;
    // Devuelve la hoja de cada familia que estaba viva antes de la llamada.
    revokeAllForUser(userId: string, reason: RefreshRevocationReason, at: Date): Promise<RefreshSession[]>;
    activeFamilies(userId: string, now: Date): Promise<ActiveFamily[]>;
    // La fila que emitió ese access token, para saber si su sesión sigue viva sin tener el refresh token.
    findByAccessTokenId(userId: string, accessTokenId: string): Promise<RefreshSession | null>;
    deleteByUser(userId: string): Promise<void>;
    deleteExpired(before: Date, limit: number, userId?: string): Promise<number>;
}
