import type { INotificationRepository } from "../../../domain/repositories/notification-repository.js";
import { tryEnqueue } from "../../enqueue-best-effort.js";
import type { EnqueueFailureLog } from "../../enqueue-best-effort.js";
import type { NotificationConfig } from "../../notification-config.js";
import type { JobQueue } from "../../job-queue.js";
import { NOTIFICATION_JOB, notificationJobId } from "../../settlement-observers/queue-notification-observer.js";

export interface ReconcileReport {
    found: number;
    enqueued: number;
    duplicates: number;
    failed: number;
}

export type ReconcileSettings = Pick<
    NotificationConfig,
    "reconcileGraceSeconds" | "reconcileWindowHours" | "reconcileBatch"
> & {
    enqueueTimeoutMs: number;
};

// Cubre el hueco entre el commit y el encolado (Redis caído, proceso muerto) sin outbox: lo que el historial tiene y la
// bandeja no, vuelve a la cola con el mismo jobId, así que el reintento es idempotente y no duplica trabajos en curso.
export class ReconcileNotifications {
    constructor(
        private readonly notifications: INotificationRepository,
        private readonly queue: JobQueue,
        private readonly settings: ReconcileSettings,
        private readonly log: EnqueueFailureLog = () => undefined,
    ) {}

    // shouldStop corta el ciclo entre ids al apagar el proceso: un barrido con la cola colgada no retiene el cierre.
    async execute({ now, shouldStop }: { now: Date; shouldStop?: () => boolean }): Promise<ReconcileReport> {
        const { reconcileGraceSeconds, reconcileWindowHours, reconcileBatch, enqueueTimeoutMs } = this.settings;
        const ids = await this.notifications.findUnnotifiedEntryIds({
            after: new Date(now.getTime() - reconcileWindowHours * 3_600_000),
            before: new Date(now.getTime() - reconcileGraceSeconds * 1000),
            limit: reconcileBatch,
        });
        const report: ReconcileReport = { found: ids.length, enqueued: 0, duplicates: 0, failed: 0 };
        for (const id of ids) {
            if (shouldStop?.()) break;
            const outcome = await tryEnqueue(
                this.queue,
                NOTIFICATION_JOB,
                { historyEntryId: id },
                this.log,
                enqueueTimeoutMs,
                { jobId: notificationJobId(id) },
            );
            if (outcome === "enqueued") report.enqueued += 1;
            else if (outcome === "duplicate") report.duplicates += 1;
            else report.failed += 1;
        }
        return report;
    }
}
