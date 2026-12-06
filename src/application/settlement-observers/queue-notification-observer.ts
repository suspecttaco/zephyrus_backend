import { enqueueBestEffort } from "../enqueue-best-effort.js";
import type { EnqueueFailureLog } from "../enqueue-best-effort.js";
import type { JobQueue } from "../job-queue.js";
import type { SettlementChangedEvent, SettlementObserver } from "../settlement-events.js";

export const NOTIFICATION_JOB = "notification.settlement";

// Sin ":" (BullMQ lo reserva). Productor, handler y barrido de recuperación comparten esta única fuente.
export const notificationJobId = (historyEntryId: string): string => `notif-${historyEntryId}`;

export class QueueNotificationObserver implements SettlementObserver {
    constructor(
        private readonly queue: JobQueue,
        private readonly timeoutMs: number,
        private readonly log: EnqueueFailureLog,
    ) {}

    onSettlementChanged(event: SettlementChangedEvent): void {
        // El trabajo solo lleva el id: el handler relee entrada y liquidación, así que la cola no guarda datos.
        void enqueueBestEffort(
            this.queue,
            NOTIFICATION_JOB,
            { historyEntryId: event.historyEntryId },
            this.log,
            this.timeoutMs,
            { jobId: notificationJobId(event.historyEntryId) },
        );
    }
}
