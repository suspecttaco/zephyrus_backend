import { log } from "./logging/logger.js";
import type { SettlementTransition } from "../domain/entities/settlement-transition.js";
import type { SettlementStatus } from "../domain/enums.js";

export interface SettlementChangedEvent {
    historyEntryId: string;
    settlementId: string;
    groupId: string;
    fromStatus: SettlementStatus | null;
    toStatus: SettlementStatus;
}

export interface SettlementObserver {
    onSettlementChanged(event: SettlementChangedEvent): void | Promise<void>;
}

export type ObserverFailureLog = (observerName: string, error: unknown) => void;

export function toSettlementEvent(entry: SettlementTransition, groupId: string): SettlementChangedEvent {
    return {
        historyEntryId: entry.id,
        settlementId: entry.settlementId,
        groupId,
        fromStatus: entry.fromStatus,
        toStatus: entry.toStatus,
    };
}

const defaultLog: ObserverFailureLog = (observerName, error) => {
    log.error("observer_failed", { name: observerName, error: error instanceof Error ? error.name : "unknown" });
};

// Sujeto del patrón Observer. publish nunca lanza ni espera: un observador lento o roto no puede alterar la
// respuesta del caso de uso que ya confirmó su transacción.
export class SettlementEventPublisher {
    private readonly observers = new Set<SettlementObserver>();

    constructor(private readonly log: ObserverFailureLog = defaultLog) {}

    subscribe(observer: SettlementObserver): () => void {
        this.observers.add(observer);
        return () => {
            this.observers.delete(observer);
        };
    }

    publish(event: SettlementChangedEvent): void {
        for (const observer of [...this.observers]) {
            const name = observer.constructor.name;
            try {
                const pending = observer.onSettlementChanged(event);
                if (pending instanceof Promise) {
                    pending.catch((error: unknown) => {
                        this.report(name, error);
                    });
                }
            } catch (error) {
                this.report(name, error);
            }
        }
    }

    private report(name: string, error: unknown): void {
        try {
            this.log(name, error);
        } catch {
            return;
        }
    }
}

export const noopSettlementEvents: Pick<SettlementEventPublisher, "publish"> = {
    publish: () => undefined,
};
