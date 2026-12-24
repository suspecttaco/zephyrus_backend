import type { AccountToken, AccountTokenPurpose } from "../entities/account-token.js";

export interface IAccountTokenRepository {
    insert(token: AccountToken): Promise<void>;
    findByHash(tokenHash: string): Promise<AccountToken | null>;
    // Atómico: de dos consumos concurrentes solo uno recibe el token; usado, caducado o de otro propósito da null.
    consume(tokenHash: string, purpose: AccountTokenPurpose, now: Date): Promise<AccountToken | null>;
    // Suma un intento al último código vigente en una sola operación; null si no hay o ya agotó el tope.
    // Fuera de la unidad de trabajo: un rollback no puede devolver intentos.
    registerAttempt(
        userId: string,
        purpose: AccountTokenPurpose,
        now: Date,
        maxAttempts: number,
    ): Promise<AccountToken | null>;
    consumeById(id: string, now: Date): Promise<AccountToken | null>;
    invalidate(userId: string, at: Date, purpose?: AccountTokenPurpose): Promise<void>;
    deleteByUser(userId: string): Promise<void>;
    deleteExpired(before: Date, limit: number): Promise<number>;
}
