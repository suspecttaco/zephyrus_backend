import { randomBytes } from "node:crypto";
import bcrypt from "bcrypt";
import { PASSWORD_HASHER_MAX_BYTES, type PasswordHasher } from "../../application/password-hasher.js";
import { DomainValidationError } from "../../domain/errors.js";
import { ConfigError } from "../persistence-config.js";
import type { PasswordHashingConfig } from "./password-hashing-config.js";

export interface BcryptEngine {
    hash(data: Buffer, cost: number): Promise<string>;
    compare(data: Buffer, hash: string): Promise<boolean>;
}

const defaultEngine: BcryptEngine = {
    hash: (data, cost) => bcrypt.hash(data, cost),
    compare: (data, hash) => bcrypt.compare(data, hash),
};

// Se aceptan costos bajos solo para las pruebas; la composición real pasa por loadPasswordHashingConfig, que impone el suelo.
const MIN_ENGINE_COST = 4;
const MAX_ENGINE_COST = 15;
const BCRYPT_HASH = /^\$2([aby])\$(\d{2})\$[./A-Za-z0-9]{53}$/;

export function parseBcryptHash(stored: string): { cost: number; prefix: string } | null {
    if (typeof stored !== "string") return null;
    const match = BCRYPT_HASH.exec(stored);
    if (!match) return null;
    const cost = Number(match[2]);
    if (cost < MIN_ENGINE_COST || cost > MAX_ENGINE_COST) return null;
    return { cost, prefix: match[1] };
}

function encode(plain: string): Buffer {
    return Buffer.from(plain.normalize("NFKC"), "utf8");
}

function isHashable(bytes: Buffer): boolean {
    return bytes.length > 0 && bytes.length <= PASSWORD_HASHER_MAX_BYTES;
}

export function createBcryptPasswordHasher(
    config: PasswordHashingConfig,
    engine: BcryptEngine = defaultEngine,
): PasswordHasher {
    if (!Number.isInteger(config.cost) || config.cost < MIN_ENGINE_COST || config.cost > MAX_ENGINE_COST) {
        throw new ConfigError(
            "cost",
            `must be an integer between ${String(MIN_ENGINE_COST)} and ${String(MAX_ENGINE_COST)}`,
        );
    }

    let decoy: Promise<string> | undefined;
    // Se descarta si falla para no dejar un rechazo memoizado de por vida.
    function decoyHash(): Promise<string> {
        decoy ??= engine.hash(randomBytes(16), config.cost).catch((error: unknown) => {
            decoy = undefined;
            throw error;
        });
        return decoy;
    }

    return {
        async hash(plain) {
            const bytes = encode(plain);
            // bcrypt trunca en silencio a 72 bytes: se rechaza antes de hashear en lugar de aceptar claves indistinguibles.
            if (!isHashable(bytes)) {
                throw new DomainValidationError(
                    `password must be between 1 and ${String(PASSWORD_HASHER_MAX_BYTES)} bytes`,
                );
            }
            return engine.hash(bytes, config.cost);
        },

        async verify(plain, storedHash) {
            const bytes = encode(plain);
            if (!isHashable(bytes)) return false;
            // compare devuelve false de inmediato ante formatos desconocidos: el señuelo evita ese atajo de tiempo.
            if (parseBcryptHash(storedHash) === null) {
                await engine.compare(bytes, await decoyHash());
                return false;
            }
            // $2y$ y $2b$ son el mismo algoritmo, pero el motor nativo solo reconoce $2a$ y $2b$.
            return engine.compare(bytes, storedHash.replace(/^\$2y\$/, "$$2b$$"));
        },

        needsRehash(storedHash) {
            const parsed = parseBcryptHash(storedHash);
            return parsed?.prefix !== "b" || parsed.cost !== config.cost;
        },
    };
}
