export interface NotificationConfig {
    reconcileIntervalMs: number;
    reconcileGraceSeconds: number;
    reconcileWindowHours: number;
    reconcileBatch: number;
    cutoffLeadDays: number;
    cutoffScanIntervalMs: number;
    cutoffScanBatch: number;
    installmentChargeScanIntervalMs: number;
    installmentChargeScanBatch: number;
}
