import { addDays, civilToIso } from "../../../domain/civil-date.js";
import type { CivilDate } from "../../../domain/civil-date.js";
import { nextCutOffDate } from "../../../domain/card-cutoff.js";
import { cycleContaining } from "../../../domain/statement-cycle.js";
import { DEFAULT_TIME_ZONE } from "../../../domain/time-zone-catalog.js";
import type { InstallmentPurchase } from "../../../domain/entities/installment-purchase.js";
import type { IAccountRepository } from "../../../domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../../../domain/repositories/installment-purchase-repository.js";
import { todayIn } from "../../business-date.js";
import { hasStatementCycle } from "../../statement-activity.js";
import { fixedTimeZoneResolver } from "../../time-zone-resolver.js";
import type { TimeZoneResolver } from "../../time-zone-resolver.js";
import { tryEnqueue } from "../../enqueue-best-effort.js";
import type { EnqueueFailureLog } from "../../enqueue-best-effort.js";
import { INSTALLMENT_CHARGE_JOB, installmentChargeJobId } from "../../installment-charge-job.js";
import type { JobQueue } from "../../job-queue.js";
import { directUnitOfWork } from "../../unit-of-work.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { ReconcileReport } from "../notifications/reconcile-notifications.js";

// Prefiltro por exceso: el SQL no conoce la zona de cada dueño, así que consulta con el día civil más adelantado del catálogo
// (UTC+14) y la decisión exacta se toma por compra con la zona de su dueño.
const EASTERNMOST_TIME_ZONE = "Pacific/Kiritimati";

export interface InstallmentChargeScheduleSettings {
    batch: number;
    enqueueTimeoutMs: number;
}

// El barrido solo propone qué mensualidades vencieron; ChargeInstallment relee bajo bloqueo y decide. Las compras de
// datos previos sin calendario se inicializan aquí una sola vez.
export class ScheduleInstallmentCharges {
    constructor(
        private readonly purchases: IInstallmentPurchaseRepository,
        private readonly accounts: IAccountRepository,
        private readonly queue: JobQueue,
        private readonly settings: InstallmentChargeScheduleSettings,
        private readonly log: EnqueueFailureLog = () => undefined,
        private readonly unitOfWork: UnitOfWork = directUnitOfWork,
        private readonly zones: TimeZoneResolver = fixedTimeZoneResolver(),
    ) {}

    async execute({ now, shouldStop }: { now: Date; shouldStop?: () => boolean }): Promise<ReconcileReport> {
        const { batch, enqueueTimeoutMs } = this.settings;
        const prefilterDay = todayIn(now, EASTERNMOST_TIME_ZONE);
        const report: ReconcileReport = { found: 0, enqueued: 0, duplicates: 0, failed: 0 };
        let afterId: string | null = null;
        for (;;) {
            if (shouldStop?.()) break;
            const purchases = await this.purchases.findDueForCharge({
                today: prefilterDay,
                afterId,
                limit: batch,
                includeUnscheduled: true,
            });
            const zoneOf = await this.zonesOf(purchases);
            for (const purchase of purchases) {
                if (shouldStop?.()) return report;
                const today = todayIn(now, zoneOf(purchase.accountId));
                const scheduled =
                    purchase.nextChargeDate === null ? await this.initializeLegacy(purchase.id, today) : purchase;
                if (!scheduled?.isChargeDue(today)) continue;
                report.found += 1;
                const number = scheduled.paidInstallments + 1;
                const outcome = await tryEnqueue(
                    this.queue,
                    INSTALLMENT_CHARGE_JOB,
                    { purchaseId: purchase.id, installmentNumber: number },
                    this.log,
                    enqueueTimeoutMs,
                    { jobId: installmentChargeJobId(purchase.id, number, civilToIso(today)) },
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

    // El dueño y su zona se leen una vez por tanda: nunca una consulta por compra.
    private async zonesOf(purchases: readonly InstallmentPurchase[]): Promise<(accountId: string) => string> {
        const owners = await this.accounts.findOwnerIds(purchases.map((purchase) => purchase.accountId));
        const zones = await this.zones.forUsers([...owners.values()]);
        return (accountId) => {
            const owner = owners.get(accountId);
            return (owner === undefined ? undefined : zones.get(owner.toLowerCase())) ?? DEFAULT_TIME_ZONE;
        };
    }

    // Bajo el bloqueo compra -> cuenta se relee: otro barrido que ya fijó el calendario no debe pisarse.
    private initializeLegacy(purchaseId: string, today: CivilDate): Promise<InstallmentPurchase | null> {
        return this.unitOfWork.run(async () => {
            const purchase = await this.purchases.findByIdForUpdate(purchaseId);
            if (!purchase?.isActive || purchase.nextChargeDate !== null) return null;
            const account = (await this.accounts.findForUpdate([purchase.accountId])).at(0);
            purchase.initializeSchedule(
                account && hasStatementCycle(account)
                    ? cycleContaining(account, today).start
                    : nextCutOffDate(purchase.chargeDay, addDays(today, 1)),
            );
            await this.purchases.save(purchase);
            return purchase;
        });
    }
}
