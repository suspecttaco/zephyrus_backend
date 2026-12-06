import { test } from "node:test";
import assert from "node:assert/strict";
import { loadNotificationConfig } from "../src/infrastructure/notifications/notification-config.js";
import { ConfigError } from "../src/infrastructure/persistence-config.js";

void test("R15: los valores por defecto", () => {
    assert.deepEqual(loadNotificationConfig({}), {
        reconcileIntervalMs: 60_000,
        reconcileGraceSeconds: 30,
        reconcileWindowHours: 24,
        reconcileBatch: 200,
        cutoffLeadDays: 3,
        cutoffScanIntervalMs: 3_600_000,
        cutoffScanBatch: 200,
        installmentChargeScanIntervalMs: 3_600_000,
        installmentChargeScanBatch: 200,
    });
    assert.equal(loadNotificationConfig({ NOTIFICATIONS_RECONCILE_BATCH: "" }).reconcileBatch, 200);
});

void test("R15: los limites de cada variable se aceptan y lo que queda fuera se rechaza", () => {
    const ranges: [string, number, number][] = [
        ["NOTIFICATIONS_RECONCILE_INTERVAL_MS", 1000, 3_600_000],
        ["NOTIFICATIONS_RECONCILE_GRACE_SECONDS", 5, 3600],
        ["NOTIFICATIONS_RECONCILE_WINDOW_HOURS", 1, 720],
        ["NOTIFICATIONS_RECONCILE_BATCH", 1, 1000],
        ["NOTIFICATIONS_CUTOFF_LEAD_DAYS", 1, 30],
        ["NOTIFICATIONS_CUTOFF_SCAN_INTERVAL_MS", 1000, 86_400_000],
        ["NOTIFICATIONS_CUTOFF_SCAN_BATCH", 1, 1000],
        ["INSTALLMENTS_CHARGE_SCAN_INTERVAL_MS", 1000, 86_400_000],
        ["INSTALLMENTS_CHARGE_SCAN_BATCH", 1, 1000],
    ];
    for (const [name, min, max] of ranges) {
        assert.doesNotThrow(() => loadNotificationConfig({ [name]: String(min) }), `${name} min`);
        assert.doesNotThrow(() => loadNotificationConfig({ [name]: String(max) }), `${name} max`);
        for (const bad of [String(min - 1), String(max + 1), "abc", "1.5", "-1", " 5", "1e3"]) {
            assert.throws(() => loadNotificationConfig({ [name]: bad }), ConfigError, `${name}=${bad}`);
        }
    }
});

void test("R15: el mensaje nombra la variable y no repite el valor", () => {
    for (const name of [
        "NOTIFICATIONS_RECONCILE_INTERVAL_MS",
        "NOTIFICATIONS_RECONCILE_GRACE_SECONDS",
        "NOTIFICATIONS_RECONCILE_WINDOW_HOURS",
        "NOTIFICATIONS_RECONCILE_BATCH",
        "NOTIFICATIONS_CUTOFF_LEAD_DAYS",
        "NOTIFICATIONS_CUTOFF_SCAN_INTERVAL_MS",
        "NOTIFICATIONS_CUTOFF_SCAN_BATCH",
    ]) {
        assert.throws(
            () => loadNotificationConfig({ [name]: "SECRETVALUE" }),
            (error: unknown) =>
                error instanceof ConfigError &&
                error.message.startsWith(name) &&
                !error.message.includes("SECRETVALUE"),
        );
    }
});

void test("R15: la gracia debe ser menor que la ventana", () => {
    assert.throws(
        () =>
            loadNotificationConfig({
                NOTIFICATIONS_RECONCILE_GRACE_SECONDS: "3600",
                NOTIFICATIONS_RECONCILE_WINDOW_HOURS: "1",
            }),
        (error: unknown) =>
            error instanceof ConfigError &&
            error.message.startsWith("NOTIFICATIONS_RECONCILE_GRACE_SECONDS") &&
            !error.message.includes("3600"),
    );
    assert.doesNotThrow(() =>
        loadNotificationConfig({
            NOTIFICATIONS_RECONCILE_GRACE_SECONDS: "3599",
            NOTIFICATIONS_RECONCILE_WINDOW_HOURS: "1",
        }),
    );
});

void test("R14: las variables de cortes se leen del entorno", () => {
    const config = loadNotificationConfig({
        NOTIFICATIONS_CUTOFF_LEAD_DAYS: "7",
        NOTIFICATIONS_CUTOFF_SCAN_INTERVAL_MS: "5000",
        NOTIFICATIONS_CUTOFF_SCAN_BATCH: "50",
    });
    assert.deepEqual([config.cutoffLeadDays, config.cutoffScanIntervalMs, config.cutoffScanBatch], [7, 5000, 50]);
    assert.equal(loadNotificationConfig({ NOTIFICATIONS_CUTOFF_LEAD_DAYS: "" }).cutoffLeadDays, 3);
});

void test("R8: las variables del barrido de cargos se leen del entorno y vacias usan el defecto", () => {
    const config = loadNotificationConfig({
        INSTALLMENTS_CHARGE_SCAN_INTERVAL_MS: "5000",
        INSTALLMENTS_CHARGE_SCAN_BATCH: "50",
    });
    assert.deepEqual([config.installmentChargeScanIntervalMs, config.installmentChargeScanBatch], [5000, 50]);
    const blank = loadNotificationConfig({ INSTALLMENTS_CHARGE_SCAN_BATCH: "" });
    assert.equal(blank.installmentChargeScanBatch, 200);
    assert.throws(() => loadNotificationConfig({ INSTALLMENTS_CHARGE_SCAN_BATCH: "1001" }), ConfigError);
    assert.throws(() => loadNotificationConfig({ INSTALLMENTS_CHARGE_SCAN_INTERVAL_MS: "999" }), ConfigError);
});
