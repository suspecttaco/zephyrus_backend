export const MAX_ATTEMPTS = 4;
const BACKOFF_MS = 1500;

// Un pico de CPU ajeno puede falsear una medición de tiempo y suele durar varios segundos: se repite la medición
// completa, con espera creciente, solo si no cumple. La aserción final usa siempre los mismos umbrales: nunca se relajan.
export async function measureUntil<T>(measure: () => Promise<T>, accepted: (result: T) => boolean): Promise<T> {
    let result = await measure();
    for (let attempt = 1; attempt < MAX_ATTEMPTS && !accepted(result); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, BACKOFF_MS * attempt));
        result = await measure();
    }
    return result;
}
