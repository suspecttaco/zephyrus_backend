import type { DomainAggregate, DomainEventType } from "../domain-event-types.js";
import type { DomainEvent, StoredDomainEvent } from "../entities/domain-event.js";
import type { Page, PageQuery, SortQuery } from "./pagination.js";

// `admin`: sin restricción salvo los agregados personales cuyo actor no es `userId`.
export type EventVisibility =
    | { kind: "all" }
    | { kind: "scoped"; userId: string; groupIds: readonly string[] }
    | { kind: "admin"; userId: string };

export interface EventSearchQuery extends PageQuery, SortQuery<"sequence" | "occurredAt"> {
    type?: DomainEventType;
    aggregate?: DomainAggregate;
    aggregateId?: string;
    groupId?: string;
    // from <= occurredAt < to
    from?: Date;
    to?: Date;
    // Obligatorio: el filtrado por pertenencia vive en la consulta para que `total` cuente solo lo visible.
    visibility: EventVisibility;
}

// Sin update, delete ni save: el registro es solo-append y eso es una propiedad del puerto. La única excepción es el
// borrado de una cuenta.
export interface IEventRepository {
    // Asigna la secuencia; en Postgres toma un candado transaccional que se conserva hasta el commit.
    append(event: DomainEvent): Promise<StoredDomainEvent>;
    // Por defecto, secuencia descendente.
    search(query: EventSearchQuery): Promise<Page<StoredDomainEvent>>;
    // Sin visibilidad: para consumidores internos. Secuencia ascendente, estrictamente mayor que `sequence`.
    readAfter(sequence: number, limit: number): Promise<StoredDomainEvent[]>;
    // Borra los eventos personales (sin hogar) del actor y quita la IP de los demás.
    eraseActor(userId: string): Promise<void>;
}
