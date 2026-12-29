import type { HouseholdInvitation } from "../entities/household-invitation.js";

export interface IHouseholdInvitationRepository {
    insert(invitation: HouseholdInvitation): Promise<void>;
    findByCodeHash(codeHash: string): Promise<HouseholdInvitation | null>;
    findById(id: string): Promise<HouseholdInvitation | null>;
    // De la más nueva a la más antigua.
    findPendingByGroup(groupId: string, now: Date): Promise<HouseholdInvitation[]>;
    save(invitation: HouseholdInvitation): Promise<void>;
}
