import type { SettlementPayment } from "../entities/settlement-payment.js";
import type { SettlementStatus } from "../enums.js";
import type { Page, PageQuery, ReadOptions, SortQuery } from "./pagination.js";

export type SettlementSortField = "id" | "amountInCents" | "status" | "createdAt";

export interface SettlementSearchQuery extends PageQuery, SortQuery<SettlementSortField> {
    groupId?: string;
    fromUserId?: string;
    toUserId?: string;
    status?: SettlementStatus;
    statuses?: readonly SettlementStatus[];
    includeDeleted?: boolean;
}

export interface ISettlementRepository {
    findById(id: string, options?: ReadOptions): Promise<SettlementPayment | null>;
    search(query: SettlementSearchQuery): Promise<Page<SettlementPayment>>;
    // Liquidaciones VERIFIED_SETTLED y no borradas del hogar, por creación ascendente y desempate por id: son las únicas que movieron saldos.
    findVerifiedByGroup(groupId: string): Promise<SettlementPayment[]>;
    save(settlement: SettlementPayment): Promise<void>;
    softDelete(id: string, at: Date): Promise<boolean>;
}
