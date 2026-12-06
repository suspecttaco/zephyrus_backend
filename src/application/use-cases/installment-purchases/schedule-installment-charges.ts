import { addDays, civilToIso } from "../../../domain/civil-date.js";
import type { CivilDate } from "../../../domain/civil-date.js";
import { nextCutOffDate } from "../../../domain/card-cutoff.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import { todayIn } from "../../business-date.js";
import { tryEnqueue } from "../../enqueue-best-effort.js";
import type { EnqueueFailureLog } from "../../enqueue-best-effort.js";
import { INSTALLMENT_CHARGE_JOB, installmentChargeJobId } from "../../installment-charge-job.js";
import type { JobQueue } from "../../job-queue.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { ReconcileReport } from "../notifications/reconcile-notifications.js";

export interface InstallmentChargeScheduleSettings {
    batch: number;
    enqueueTimeoutMs: number;
}

// El barrido solo propone qué mensualidades vencieron; ChargeInstallment relee bajo bloqueo y decide. Las compras de
// datos previos sin calendario se inicializan aquí una sola vez, sin cargar nada.
export class ScheduleInstallmentCharges {
    constructor(
        private readonly purchases: IInstallmentPurchaseRepository,
        private readonly accounts: IAccountRepository,
        private readonly queue: JobQueue,
        private readonly settings: InstallmentChargeScheduleSettings,
        private readonly log: EnqueueFailureLog = () => undefined,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
    ) {}

    async execute({ now, shouldStop }: { now: Date; shouldStop?: () => boolean }): Promise<ReconcileReport> {
        const { batch, enqueueTimeoutMs } = this.settings;
        const today = todayIn(now);
        const todayIso = civilToIso(today);
        const report: ReconcileReport = { found: 0, enqueued: 0, duplicates: 0, failed: 0 };
        let afterId: string | null = null;
        for (;;) {
            if (shouldStop?.()) break;
            const purchases = await this.purchases.findDueForCharge({
                today,
                afterId,
                limit: batch,
                includeUnscheduled: true,
            });
            for (const purchase of purchases) {
                if (shouldStop?.()) return report;
                if (purchase.nextChargeDate === null) {
                    await this.initializeLegacy(purchase.id, today);
                    continue;
                }
                report.found += 1;
                const number = purchase.paidInstallments + 1;
                const outcome = await tryEnqueue(
                    this.queue,
                    INSTALLMENT_CHARGE_JOB,
                    { purchaseId: purchase.id, installmentNumber: number },
                    this.log,
                    enqueueTimeoutMs,
                    { jobId: installmentChargeJobId(purchase.id, number, todayIso) },
                );
                if (outcome === "enqueued") report.enqueued += 1;
                else if (outcome === "duplicate") report.duplicates += 1;
                else report.failed += 1;
            }
            if (purchases.length < batch) break;
            afterId = purchases[purchases.length - 1].id;
        }
        return report;
    }

    // Bajo el bloqueo compra -> cuenta se relee: un pagar concurrente que ya fijó el calendario no debe pisarse.
    private initializeLegacy(purchaseId: string, today: CivilDate): Promise<void> {
        return this.unitOfWork.run(async () => {
            const purchase = await this.purchases.findByIdForUpdate(purchaseId);
            if (!purchase?.isActive || purchase.nextChargeDate !== null) return;
            const account = (await this.accounts.findForUpdate([purchase.accountId])).at(0);
            const day = account?.cutOffDay ?? purchase.chargeDay;
            purchase.initializeSchedule(nextCutOffDate(day, addDays(today, 1)));
            await this.purchases.save(purchase);
        });
    }
}
