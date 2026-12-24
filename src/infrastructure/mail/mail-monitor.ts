import { log } from "../../application/logging/logger.js";
import type { Mailer } from "../../application/mailer.js";

const CHECK_INTERVAL_MS = 86_400_000;

// Detecta una credencial revocada antes de que la descubra un usuario y, de paso, evita que caduque por desuso.
export function createMailMonitor(mailer: Mailer, intervalMs: number = CHECK_INTERVAL_MS) {
    let timer: NodeJS.Timeout | undefined;
    const check = (): void => {
        mailer.verify?.().catch(() => {
            log.warn("mail_check_failed");
        });
    };
    return {
        start(): void {
            if (!mailer.verify || timer) return;
            check();
            timer = setInterval(check, intervalMs);
            timer.unref();
        },
        stop(): Promise<void> {
            clearInterval(timer);
            timer = undefined;
            return Promise.resolve();
        },
    };
}
