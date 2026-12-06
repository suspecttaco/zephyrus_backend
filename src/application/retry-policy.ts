export interface RetryPolicy {
    maxAttempts: number;
    baseMs: number;
    maxMs: number;
}

// El exponente se acota para que 2 ** n no desborde a Infinity con intentos absurdos.
const MAX_EXPONENT = 30;

export function retryDelayMs(attempt: number, policy: Pick<RetryPolicy, "baseMs" | "maxMs">): number {
    const exponent = Math.min(Math.max(attempt - 1, 0), MAX_EXPONENT);
    return Math.min(policy.baseMs * 2 ** exponent, policy.maxMs);
}
