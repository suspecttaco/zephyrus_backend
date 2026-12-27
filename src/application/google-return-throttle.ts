import { attemptDigest } from "./attempt-digest.js";
import type { LoginAttemptStore } from "./login-attempt-store.js";

export const DEFAULT_GOOGLE_RETURN_LIMIT = 30;

const WINDOW_MS = 15 * 60_000;
const KEY_PREFIX = "auth:google:i:";

export class GoogleReturnThrottle {
    constructor(
        private readonly store: LoginAttemptStore,
        private readonly maxPerIp: number = DEFAULT_GOOGLE_RETURN_LIMIT,
    ) {}

    // Cuenta antes de llamar a Google; un fallo del almacén no bloquea la entrada, como en el login.
    async allow(ip: string): Promise<boolean> {
        try {
            const window = await this.store.increment(`${KEY_PREFIX}${attemptDigest(ip)}`, WINDOW_MS);
            return window.count <= this.maxPerIp;
        } catch {
            return true;
        }
    }
}
