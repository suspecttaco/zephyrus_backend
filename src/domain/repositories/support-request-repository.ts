import type { SupportKind, SupportRequest, SupportStatus } from "../entities/support-request.js";
import type { Page } from "./pagination.js";

export interface SupportRequestQuery {
    page: number;
    limit: number;
    userId?: string;
    status?: SupportStatus;
}

export type SupportRequestOwner = { userId: string } | { requestedBy: string };

export interface ISupportRequestRepository {
    // Una segunda solicitud de cambio abierta para la misma cuenta lanza UniqueConstraintViolationError.
    insert(request: SupportRequest): Promise<void>;
    save(request: SupportRequest): Promise<void>;
    findById(id: string): Promise<SupportRequest | null>;
    findOpenByUser(userId: string): Promise<SupportRequest | null>;
    listDue(now: Date, limit: number): Promise<SupportRequest[]>;
    // Por fecha de creación, las más recientes primero.
    search(query: SupportRequestQuery): Promise<Page<SupportRequest>>;
    // Fechas de creación posteriores a `since`, en orden ascendente.
    createdSince(owner: SupportRequestOwner, kind: SupportKind, since: Date): Promise<Date[]>;
    deleteByUser(userId: string): Promise<void>;
}
