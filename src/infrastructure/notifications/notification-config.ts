import type { NotificationConfig } from "../../application/notification-config.js";
import { ConfigError, readInteger } from "../persistence-config.js";

export function loadNotificationConfig(env: NodeJS.ProcessEnv): NotificationConfig {
    const config: NotificationConfig = {
        reconcileIntervalMs: readInteger(env, "NOTIFICATIONS_RECONCILE_INTERVAL_MS", 60_000, 1000, 3_600_000),
        reconcileGraceSeconds: readInteger(env, "NOTIFICATIONS_RECONCILE_GRACE_SECONDS", 30, 5, 3600),
        reconcileWindowHours: readInteger(env, "NOTIFICATIONS_RECONCILE_WINDOW_HOURS", 24, 1, 720),
        reconcileBatch: readInteger(env, "NOTIFICATIONS_RECONCILE_BATCH", 200, 1, 1000),
        cutoffLeadDays: readInteger(env, "NOTIFICATIONS_CUTOFF_LEAD_DAYS", 3, 1, 30),
        cutoffScanIntervalMs: readInteger(env, "NOTIFICATIONS_CUTOFF_SCAN_INTERVAL_MS", 3_600_000, 1000, 86_400_000),
        cutoffScanBatch: readInteger(env, "NOTIFICATIONS_CUTOFF_SCAN_BATCH", 200, 1, 1000),
        installmentChargeScanIntervalMs: readInteger(
            env,
            "INSTALLMENTS_CHARGE_SCAN_INTERVAL_MS",
            3_600_000,
            1000,
            86_400_000,
        ),
        installmentChargeScanBatch: readInteger(env, "INSTALLMENTS_CHARGE_SCAN_BATCH", 200, 1, 1000),
    };
    if (config.reconcileGraceSeconds >= config.reconcileWindowHours * 3600) {
        throw new ConfigError(
            "NOTIFICATIONS_RECONCILE_GRACE_SECONDS",
            "must be lower than NOTIFICATIONS_RECONCILE_WINDOW_HOURS",
        );
    }
    return config;
}
