import { ConfigError } from "./persistence-config.js";

export interface ServerConfig {
    port: number;
}

export const DEFAULT_PORT = 3000;

// Un PORT vacío (como viene en .env.example) debe equivaler a «ausente»: Number("") es 0 y abriría un puerto aleatorio.
export function loadServerConfig(env: NodeJS.ProcessEnv): ServerConfig {
    const raw = env.PORT?.trim();
    if (raw === undefined || raw === "") return { port: DEFAULT_PORT };
    const port = /^\d{1,5}$/.test(raw) ? Number(raw) : Number.NaN;
    if (!Number.isInteger(port) || port > 65535) {
        throw new ConfigError("PORT", "must be an integer between 0 and 65535");
    }
    return { port };
}
