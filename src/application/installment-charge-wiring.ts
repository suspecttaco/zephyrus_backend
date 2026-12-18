import type { IAccountRepository } from "../domain/repositories/account-repository.js";
import type { IAuditLogRepository } from "../domain/repositories/audit-log-repository.js";
import type { IEventRepository } from "../domain/repositories/event-repository.js";
import type { IInstallmentPurchaseRepository } from "../domain/repositories/installment-purchase-repository.js";
import type { IMovementRepository } from "../domain/repositories/movement-repository.js";
import type { IPersonalDebtRepository } from "../domain/repositories/personal-debt-repository.js";
import { AuditLogSink } from "./audit-log-sink.js";
import { DomainEventBus } from "./domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "./domain-event-recorder.js";
import { noInstallmentDebtSync } from "./installment-debt-sync.js";
import { SyncDebtsForPurchase } from "./use-cases/personal-debts/sync-debts-for-purchase.js";
import { ChargeInstallment } from "./use-cases/installment-purchases/charge-installment.js";
import type { UnitOfWork } from "./unit-of-work.js";
import type { TimeZoneResolver } from "./time-zone-resolver.js";

export interface InstallmentChargeWiring {
    purchases: IInstallmentPurchaseRepository;
    movements: IMovementRepository;
    accounts: IAccountRepository;
    events: IEventRepository;
    auditLogs: IAuditLogRepository;
    unitOfWork: UnitOfWork;
    // Sin deudas conectadas el cargo no sincroniza nada.
    debts?: IPersonalDebtRepository;
    bus?: DomainEventBus;
    clock?: () => Date;
    zones?: TimeZoneResolver;
}

// Mismo recorder transaccional que la app (evento y asiento de auditoría en la misma transacción), para server y worker.
export function createChargeInstallment(wiring: InstallmentChargeWiring): ChargeInstallment {
    const recorder = new TransactionalDomainEventRecorder({
        events: wiring.events,
        unitOfWork: wiring.unitOfWork,
        bus: wiring.bus ?? new DomainEventBus(),
        sinks: [new AuditLogSink(wiring.auditLogs)],
        clock: wiring.clock,
    });
    const debtSync = wiring.debts
        ? new SyncDebtsForPurchase(wiring.debts, recorder, wiring.clock)
        : noInstallmentDebtSync;
    return new ChargeInstallment(
        wiring.purchases,
        wiring.movements,
        wiring.accounts,
        wiring.unitOfWork,
        recorder,
        debtSync,
        wiring.zones,
    );
}
