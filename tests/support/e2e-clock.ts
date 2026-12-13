import { pathToFileURL } from "node:url";
import { join } from "node:path";

// Mediodía del 12 de diciembre de 2026 en Ciudad de México: el flujo no depende del día en que corre.
export const E2E_NOW = new Date("2026-12-12T18:00:00.000Z");

export function fixedClockEnv(now: Date = E2E_NOW): Record<string, string> {
    const preload = pathToFileURL(join(import.meta.dirname, "e2e-clock-preload.ts")).href;
    return { E2E_FIXED_NOW: now.toISOString(), NODE_OPTIONS: `--import tsx --import ${preload}` };
}
