import { RETENTION_INTERVAL_MS, type RunDataRetention } from "../../application/data-retention.js";
import {
    NotificationReconciler,
    type NotificationReconcilerOptions,
} from "../../application/use-cases/notifications/notification-reconciler.js";

type Timers = Pick<NotificationReconcilerOptions, "setTimer" | "clearTimer">;

export function createRetentionSweeper(
    retention: Pick<RunDataRetention, "execute">,
    now: () => Date = () => new Date(),
    timers: Timers = {},
): NotificationReconciler {
    return new NotificationReconciler({
        ...timers,
        label: "data_retention",
        intervalMs: RETENTION_INTERVAL_MS,
        run: async ({ stopping }) => {
            await retention.execute({ now: now(), shouldStop: stopping });
            // La pasada ya registra su propia línea: un informe vacío evita una segunda.
            return { found: 0, enqueued: 0, duplicates: 0, failed: 0 };
        },
    });
}
