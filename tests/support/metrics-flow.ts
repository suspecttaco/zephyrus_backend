import { startCachedApp } from "./cache-http-support.js";

export const METRICS_FLOW_TOKEN = "metrics-flow-token-0123456789";
export const METRICS_ROUTE = "/api/v1/metricas/rendimiento";

export interface MetricsStep {
    method: string;
    path: string;
    status: number;
}

// Recorre la ruta con y sin METRICS_TOKEN para observar sus cuatro codigos documentados (200, 401, 404 y 405).
export async function metricsFlow(): Promise<MetricsStep[]> {
    const steps: MetricsStep[] = [];
    const call = async (baseURL: string, method: string, headers: Record<string, string> = {}): Promise<void> => {
        const res = await fetch(`${baseURL}${METRICS_ROUTE}`, { method, headers });
        await res.arrayBuffer();
        steps.push({ method, path: METRICS_ROUTE, status: res.status });
    };
    const enabled = await startCachedApp({
        metricsToken: METRICS_FLOW_TOKEN,
        pool: { max: 10, total: 1, idle: 1, waiting: 0, errors: 0 },
    });
    try {
        await call(enabled.baseURL, "GET", { authorization: `Bearer ${METRICS_FLOW_TOKEN}` });
        await call(enabled.baseURL, "GET");
        await call(enabled.baseURL, "PUT", { authorization: `Bearer ${METRICS_FLOW_TOKEN}` });
    } finally {
        await enabled.close();
    }
    const disabled = await startCachedApp();
    try {
        await call(disabled.baseURL, "GET", { authorization: `Bearer ${METRICS_FLOW_TOKEN}` });
    } finally {
        await disabled.close();
    }
    return steps;
}
