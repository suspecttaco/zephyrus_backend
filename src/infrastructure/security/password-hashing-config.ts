import { readInteger } from "../persistence-config.js";

export interface PasswordHashingConfig {
    cost: number;
}

// Suelo 12 por RNF-21; el techo evita que una variable mal escrita cuelgue el servidor (el costo es exponencial).
export const PASSWORD_HASHING_LIMITS = { cost: { min: 12, max: 15 } } as const;

export const DEFAULT_PASSWORD_HASHING_CONFIG: PasswordHashingConfig = { cost: PASSWORD_HASHING_LIMITS.cost.min };

export function loadPasswordHashingConfig(env: NodeJS.ProcessEnv): PasswordHashingConfig {
    const { min, max } = PASSWORD_HASHING_LIMITS.cost;
    return { cost: readInteger(env, "PASSWORD_HASH_COST", min, min, max) };
}
