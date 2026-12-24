import type { AccountToken, AccountTokenPurpose } from "../entities/account-token.js";

export interface IAccountTokenRepository {
    insert(token: AccountToken): Promise<void>;
    findByHash(tokenHash: string): Promise<AccountToken | null>;
    // Atómico: de dos consumos concurrentes solo uno recibe el token; usado, caducado o de otro propósito da null.
    consume(tokenHash: string, purpose: AccountTokenPurpose, now: Date): Promise<AccountToken | null>;
    invalidate(userId: string, at: Date, purpose?: AccountTokenPurpose): Promise<void>;
    deleteByUser(userId: string): Promise<void>;
    deleteExpired(before: Date, limit: number): Promise<number>;
}
