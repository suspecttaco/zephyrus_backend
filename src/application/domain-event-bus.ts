import type { StoredDomainEvent } from "../domain/entities/domain-event.js";
import { log } from "./logging/logger.js";

export interface DomainEventHandler {
    handle(stored: StoredDomainEvent): void | Promise<void>;
}

// En proceso y tras el commit: la entrega es al-menos-una-vez desde la perspectiva de un consumidor, que se pone al
// día con IEventRepository.readAfter si el proceso cae entre el commit y la entrega.
export class DomainEventBus {
    private readonly handlers: DomainEventHandler[] = [];

    subscribe(handler: DomainEventHandler): () => void {
        this.handlers.push(handler);
        return () => {
            const index = this.handlers.indexOf(handler);
            if (index >= 0) this.handlers.splice(index, 1);
        };
    }

    // Nunca lanza ni espera: un manejador roto no altera la respuesta ni a los demás. El log no lleva el payload.
    dispatch(stored: StoredDomainEvent): void {
        for (const handler of [...this.handlers]) {
            try {
                const outcome = handler.handle(stored);
                if (outcome instanceof Promise) {
                    outcome.catch(() => {
                        log.error("domain_event_handler_failed", { type: stored.event.type, rejected: true });
                    });
                }
            } catch {
                log.error("domain_event_handler_failed", { type: stored.event.type, rejected: false });
            }
        }
    }
}
