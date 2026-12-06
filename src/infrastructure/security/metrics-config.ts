import { ConfigError } from "../persistence-config.js";

export const METRICS_TOKEN_MIN_LENGTH = 16;

export interface MetricsConfig {
    token: string | undefined;
}

// Sin la variable la ruta no se monta: unas metricas internas no deben existir por omision.
export function loadMetricsConfig(env: NodeJS.ProcessEnv): MetricsConfig {
    const raw = env.METRICS_TOKEN;
    if (raw === undefined) return { token: undefined };
    if (raw.length < METRICS_TOKEN_MIN_LENGTH) {
        throw new ConfigError("METRICS_TOKEN", `must be at least ${String(METRICS_TOKEN_MIN_LENGTH)} characters`);
    }
    return { token: raw };
}
