export const PASSWORD_HASHER_MAX_BYTES = 72;

export interface PasswordHasher {
    hash(plain: string): Promise<string>;
    verify(plain: string, storedHash: string): Promise<boolean>;
    needsRehash(storedHash: string): boolean;
}
