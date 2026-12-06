import type { HouseholdDebtCollection } from "../entities/household-debt-collection.js";
import type { Page, PageQuery } from "./pagination.js";

export interface HouseholdDebtCollectionSearchQuery extends PageQuery {
    debtId: string;
}

export interface IHouseholdDebtCollectionRepository {
    // Más recientes primero, desempate por id.
    search(query: HouseholdDebtCollectionSearchQuery): Promise<Page<HouseholdDebtCollection>>;
    countByDebt(debtId: string): Promise<number>;
    // Todos los cobros del hogar, por creación ascendente y desempate por id.
    findByGroup(groupId: string): Promise<HouseholdDebtCollection[]>;
    findByIdempotencyKey(debtId: string, actorUserId: string, key: string): Promise<HouseholdDebtCollection | null>;
    save(collection: HouseholdDebtCollection): Promise<void>;
}
