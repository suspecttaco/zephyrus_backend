import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import { tryEnqueue } from "../../enqueue-best-effort.js";
import type { EnqueueFailureLog } from "../../enqueue-best-effort.js";
import type { JobQueue } from "../../job-queue.js";
import { PAYMENT_REMINDER_JOB, paymentReminderJobId } from "../../payment-reminder-job.js";
import type { ReconcileReport } from "./reconcile-notifications.js";

export interface PaymentReminderScheduleSettings {
    batch: number;
    enqueueTimeoutMs: number;
}

// Un trabajo por usuario; el handler relee sus datos y preferencias, así que aquí no se filtra nada más.
export class SchedulePaymentReminders {
    constructor(
        private readonly users: Pick<IUserRepository, "findActiveIds">,
        private readonly queue: JobQueue,
        private readonly settings: PaymentReminderScheduleSettings,
        private readonly log: EnqueueFailureLog = () => undefined,
    ) {}

    async execute({ now, shouldStop }: { now: Date; shouldStop?: () => boolean }): Promise<ReconcileReport> {
        const { batch, enqueueTimeoutMs } = this.settings;
        const report: ReconcileReport = { found: 0, enqueued: 0, duplicates: 0, failed: 0 };
        let afterId: string | null = null;
        for (;;) {
            if (shouldStop?.()) break;
            const userIds = await this.users.findActiveIds({ afterId, limit: batch });
            for (const userId of userIds) {
                if (shouldStop?.()) return report;
                report.found += 1;
                const outcome = await tryEnqueue(
                    this.queue,
                    PAYMENT_REMINDER_JOB,
                    { userId },
                    this.log,
                    enqueueTimeoutMs,
                    // El siguiente barrido del mismo día debe poder volver a revisar al usuario.
                    { jobId: paymentReminderJobId(userId, now), releaseOnComplete: true },
                );
                if (outcome === "enqueued") report.enqueued += 1;
                else if (outcome === "duplicate") report.duplicates += 1;
                else report.failed += 1;
            }
            if (userIds.length < batch) break;
            afterId = userIds[userIds.length - 1];
        }
        return report;
    }
}
