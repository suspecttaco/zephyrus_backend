export interface NotificationConfig {
    reconcileIntervalMs: number;
    reconcileGraceSeconds: number;
    reconcileWindowHours: number;
    reconcileBatch: number;
    cutoffScanIntervalMs: number;
    cutoffScanBatch: number;
    installmentChargeScanIntervalMs: number;
    installmentChargeScanBatch: number;
}
