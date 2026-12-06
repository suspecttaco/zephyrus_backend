import type { PasswordHasher } from "../../src/application/password-hasher.js";
import { createBcryptPasswordHasher } from "../../src/infrastructure/security/bcrypt-password-hasher.js";
import type { PasswordHashingConfig } from "../../src/infrastructure/security/password-hashing-config.js";

export const FAST_HASHING_CONFIG: PasswordHashingConfig = { cost: 4 };

export function fastPasswordHasher(config: PasswordHashingConfig = FAST_HASHING_CONFIG): PasswordHasher {
    return createBcryptPasswordHasher(config);
}

export interface SpyHasher extends PasswordHasher {
    calls: {
        hash: string[];
        verify: { plain: string; storedHash: string }[];
        needsRehash: string[];
    };
}

export function spyHasher(inner: PasswordHasher): SpyHasher {
    const calls: SpyHasher["calls"] = { hash: [], verify: [], needsRehash: [] };
    return {
        calls,
        hash(plain) {
            calls.hash.push(plain);
            return inner.hash(plain);
        },
        verify(plain, storedHash) {
            calls.verify.push({ plain, storedHash });
            return inner.verify(plain, storedHash);
        },
        needsRehash(storedHash) {
            calls.needsRehash.push(storedHash);
            return inner.needsRehash(storedHash);
        },
    };
}

export const SEED_TEST_PASSWORD = "dev-only-Passw0rd";

export function seedInputs(): { passwordHasher: PasswordHasher; password: string } {
    return { passwordHasher: fastPasswordHasher(), password: SEED_TEST_PASSWORD };
}
