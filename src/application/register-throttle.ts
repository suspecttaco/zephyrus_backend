import { isIPv6 } from "node:net";
import { attemptDigest } from "./attempt-digest.js";
import type { AttemptWindow, LoginAttemptStore } from "./login-attempt-store.js";

export interface RegisterRateLimitConfig {
    // 0 desactiva esa ventana.
    maxPerIpHour: number;
    maxPerIpDay: number;
}

export const DEFAULT_REGISTER_RATE_LIMIT_CONFIG: RegisterRateLimitConfig = { maxPerIpHour: 10, maxPerIpDay: 30 };

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const KEY_PREFIX = "auth:register:";

const excess = (window: AttemptWindow, max: number): number => (window.count > max ? window.ttlMs : 0);

// En IPv6 un solo abonado dispone de un /64 entero: contar por dirección completa se esquiva rotándola.
export function registerThrottleSource(ip: string): string {
    const address = ip.split("%")[0];
    if (!isIPv6(address)) return ip;
    const [head, tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::");
    const left = head ? head.split(":") : [];
    const right = tail ? tail.split(":") : [];
    const groups = [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
    if (groups.slice(0, 5).every((group) => group === "0") && groups[5] === "ffff") {
        const [high, low] = [parseInt(groups[6], 16), parseInt(groups[7], 16)];
        return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
    }
    return `${groups.slice(0, 4).join(":")}::/64`;
}

export class RegisterThrottle {
    constructor(
        private readonly store: LoginAttemptStore,
        private readonly config: RegisterRateLimitConfig = DEFAULT_REGISTER_RATE_LIMIT_CONFIG,
    ) {}

    // Cuenta el intento y devuelve 0 si se permite, o los segundos a esperar. Un fallo del almacén deja pasar.
    async consume(ip: string): Promise<number> {
        const { maxPerIpHour, maxPerIpDay } = this.config;
        try {
            const digest = attemptDigest(registerThrottleSource(ip));
            const dayKey = `${KEY_PREFIX}d:${digest}`;
            let waitMs = 0;
            if (maxPerIpHour > 0) {
                waitMs = excess(await this.store.increment(`${KEY_PREFIX}h:${digest}`, HOUR_MS), maxPerIpHour);
            }
            if (maxPerIpDay > 0) {
                if (waitMs === 0) {
                    waitMs = excess(await this.store.increment(dayKey, DAY_MS), maxPerIpDay);
                } else {
                    // Rechazado por la hora: se consulta el día sin gastarlo, para no anunciar una espera que no bastaría.
                    const byDay = await this.store.read(dayKey);
                    if (byDay.count >= maxPerIpDay) waitMs = Math.max(waitMs, byDay.ttlMs);
                }
            }
            return Math.ceil(waitMs / 1000);
        } catch {
            return 0;
        }
    }
}
