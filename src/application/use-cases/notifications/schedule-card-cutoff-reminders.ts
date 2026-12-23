import { DEFAULT_TIME_ZONE } from "../../../domain/time-zone-catalog.js";
import { cutOffInfo } from "../../../domain/card-cutoff.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import { CARD_CUTOFF_JOB, cardCutOffJobId } from "../../card-cutoff-job.js";
import { todayIn } from "../../business-date.js";
import { tryEnqueue } from "../../enqueue-best-effort.js";
import type { EnqueueFailureLog } from "../../enqueue-best-effort.js";
import type { JobQueue } from "../../job-queue.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import type { ReconcileReport } from "./reconcile-notifications.js";

export interface CardCutoffScheduleSettings {
    leadDays: number;
    batch: number;
    enqueueTimeoutMs: number;
}

// El barrido solo decide qué tarjetas están dentro de la ventana; el handler relee la cuenta y decide si avisa. Así un
// reinicio, una edición del día de corte o una cuenta nueva se corrigen en el siguiente ciclo sin ganchos ni cancelaciones.
export class ScheduleCardCutoffReminders {
    constructor(
        private readonly accounts: IAccountRepository,
        private readonly queue: JobQueue,
        private readonly settings: CardCutoffScheduleSettings,
        private readonly log: EnqueueFailureLog = () => undefined,
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute({ now, shouldStop }: { now: Date; shouldStop?: () => boolean }): Promise<ReconcileReport> {
        const { leadDays, batch, enqueueTimeoutMs } = this.settings;
        const report: ReconcileReport = { found: 0, enqueued: 0, duplicates: 0, failed: 0 };
        let afterId: string | null = null;
        for (;;) {
            if (shouldStop?.()) break;
            const accounts = await this.accounts.findCreditWithCutOff({ afterId, limit: batch });
            const zoneOf = await this.zones.forUsers(accounts.map((account) => account.userId));
            for (const account of accounts) {
                if (shouldStop?.()) return report;
                if (account.cutOffDay === null) continue;
                const info = cutOffInfo(
                    account.cutOffDay,
                    todayIn(now, zoneOf.get(account.userId.toLowerCase()) ?? DEFAULT_TIME_ZONE),
                );
                if (info.daysUntilCutOff > leadDays) continue;
                report.found += 1;
                const outcome = await tryEnqueue(
                    this.queue,
                    CARD_CUTOFF_JOB,
                    { accountId: account.id, cutOffDate: info.nextCutOffDate },
                    this.log,
                    enqueueTimeoutMs,
                    // El handler puede confirmar sin avisar (aún sin deuda): el siguiente barrido debe poder reencolar.
                    { jobId: cardCutOffJobId(account.id, info.nextCutOffDate), releaseOnComplete: true },
                );
                if (outcome === "enqueued") report.enqueued += 1;
                else if (outcome === "duplicate") report.duplicates += 1;
                else report.failed += 1;
            }
            if (accounts.length < batch) break;
            afterId = accounts[accounts.length - 1].id;
        }
        return report;
    }
}
