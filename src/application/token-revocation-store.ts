export interface TokenRevocationStore {
    revoke(tokenId: string, ttlMs: number): Promise<void>;
    isRevoked(tokenId: string): Promise<boolean>;
}
