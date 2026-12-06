import type { TrustProxySetting } from "../../application/trust-proxy-setting.js";
import { isIP } from "node:net";
import { ConfigError } from "../persistence-config.js";

export type { TrustProxySetting };

const MAX_HOPS = 10;
const NAMED_RANGES = new Set(["loopback", "linklocal", "uniquelocal"]);

function isTrustedEntry(entry: string): boolean {
    if (NAMED_RANGES.has(entry) || isIP(entry) !== 0) return true;
    const slash = entry.indexOf("/");
    if (slash < 0) return false;
    const family = isIP(entry.slice(0, slash));
    const prefix = entry.slice(slash + 1);
    if (family === 0 || !/^\d{1,3}$/.test(prefix)) return false;
    return Number(prefix) <= (family === 4 ? 32 : 128);
}

// `true` y `*` se rechazan a propósito: confiar en todo permite falsificar X-Forwarded-For y evadir el freno de login.
// El mensaje nombra la variable y nunca repite el valor.
export function loadTrustProxy(env: NodeJS.ProcessEnv): TrustProxySetting {
    const raw = env.TRUST_PROXY?.trim() ?? "";
    if (raw === "" || raw === "false" || raw === "0") return false;
    if (/^[1-9]\d?$/.test(raw)) {
        const hops = Number(raw);
        if (hops <= MAX_HOPS) return hops;
    } else {
        const entries = raw.split(",").map((entry) => entry.trim());
        if (entries.every((entry) => entry !== "" && isTrustedEntry(entry))) return entries;
    }
    throw new ConfigError(
        "TRUST_PROXY",
        `must be false, an integer from 1 to ${String(MAX_HOPS)}, or a comma-separated list of loopback, linklocal, uniquelocal, IP addresses or CIDR ranges`,
    );
}
