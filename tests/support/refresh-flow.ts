import { startRefreshApp } from "./refresh-http.js";

export interface RefreshStep {
    method: string;
    path: string;
    status: number;
}

const REFRESH = "/api/v1/auth/refresh-token";

// Recorre la renovacion con limite de un intento para observar 200, 409, 401 y 429.
export async function refreshFlow(): Promise<RefreshStep[]> {
    const steps: RefreshStep[] = [];
    const app = await startRefreshApp({ rateLimit: { maxAttempts: 1, windowSeconds: 900 } });
    try {
        const { body } = await app.signUp();
        const record = async (response: Response): Promise<void> => {
            await response.arrayBuffer();
            steps.push({ method: "POST", path: REFRESH, status: response.status });
        };
        await record(await app.refresh({ refreshToken: body.refreshToken }));
        await record(await app.refresh({ refreshToken: body.refreshToken }));
        await record(await app.refresh({ refreshToken: "u".repeat(43) }));
        await record(await app.refresh({ refreshToken: "v".repeat(43) }));
    } finally {
        await app.close();
    }
    return steps;
}
