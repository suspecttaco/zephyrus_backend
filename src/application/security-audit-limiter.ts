import { NOISE_SECURITY_ACTIONS } from "../domain/security-audit-types.js";

const DAY_MS = 86_400_000;
const NOISE: ReadonlySet<string> = new Set(NOISE_SECURITY_ACTIONS);

export interface SecurityAuditLimiterConfig {
    windowSeconds: number;
    perKey: number;
    perIp: number;
    global: number;
    maxKeys: number;
    // Filas de ruido por día: lo que cualquiera puede provocar desde fuera no puede llenar la base.
    noisePerDay: number;
}

export const DEFAULT_SECURITY_AUDIT_LIMITS: SecurityAuditLimiterConfig = {
    windowSeconds: 60,
    perKey: 5,
    perIp: 30,
    global: 300,
    maxKeys: 10_000,
    noisePerDay: 2000,
};

export type Admission =
    | { kind: "admit" }
    | { kind: "suppress"; marker: "burst_key" | "burst_ip" | null }
    | { kind: "drop"; firstInWindow: boolean };

export interface AdmissionScope {
    action: string;
    ip: string | null;
    principal: string;
    resource: string | null;
}

// Sin E/S y de tamaño acotado: solo cuenta lo admitido, así que sus mapas nunca superan `global` claves por ventana.
export class SecurityAuditLimiter {
    private window = Number.NaN;
    private keys = new Map<string, number>();
    private ips = new Map<string, number>();
    private markers = new Set<string>();
    private total = 0;
    private dropAnnounced = false;
    private day = Number.NaN;
    private noise = 0;
    private noiseAnnounced = false;

    constructor(
        private readonly config: SecurityAuditLimiterConfig = DEFAULT_SECURITY_AUDIT_LIMITS,
        private readonly clock: () => Date = () => new Date(),
    ) {}

    admit(scope: AdmissionScope): Admission {
        this.roll();
        const noisy = NOISE.has(scope.action);
        if (noisy && this.noise >= this.config.noisePerDay) {
            const firstInWindow = !this.noiseAnnounced;
            this.noiseAnnounced = true;
            return { kind: "drop", firstInWindow };
        }
        if (this.total >= this.config.global) {
            const firstInWindow = !this.dropAnnounced;
            this.dropAnnounced = true;
            return { kind: "drop", firstInWindow };
        }
        const ip = scope.ip ?? "-";
        const key = `${scope.action}|${ip}|${scope.principal}|${scope.resource ?? "-"}`;
        const keyCount = this.keys.get(key);
        if (keyCount === undefined ? this.keys.size >= this.config.maxKeys : keyCount >= this.config.perKey) {
            return this.suppress("burst_key", `k|${key}`);
        }
        const ipCount = this.ips.get(ip);
        if (ipCount === undefined ? this.ips.size >= this.config.maxKeys : ipCount >= this.config.perIp) {
            return this.suppress("burst_ip", `i|${ip}`);
        }
        this.keys.set(key, (keyCount ?? 0) + 1);
        this.ips.set(ip, (ipCount ?? 0) + 1);
        this.total += 1;
        if (noisy) this.noise += 1;
        return { kind: "admit" };
    }

    private suppress(marker: "burst_key" | "burst_ip", markerKey: string): Admission {
        // El marcador cuenta contra el tope global: con el tope agotado no se escribe nada más.
        const exhausted = this.total >= this.config.global || this.noise >= this.config.noisePerDay;
        if (this.markers.has(markerKey) || exhausted) {
            return { kind: "suppress", marker: null };
        }
        this.markers.add(markerKey);
        this.total += 1;
        this.noise += 1;
        return { kind: "suppress", marker };
    }

    private roll(): void {
        const today = Math.floor(this.clock().getTime() / DAY_MS);
        if (today !== this.day) {
            this.day = today;
            this.noise = 0;
            this.noiseAnnounced = false;
        }
        const current = Math.floor(this.clock().getTime() / (this.config.windowSeconds * 1000));
        if (current === this.window) return;
        this.window = current;
        this.keys = new Map();
        this.ips = new Map();
        this.markers = new Set();
        this.total = 0;
        this.dropAnnounced = false;
    }
}
