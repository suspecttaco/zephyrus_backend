import type { HouseholdInvitation } from "../../domain/entities/household-invitation.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type { IHouseholdInvitationRepository } from "../../domain/repositories/household-invitation-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import type { RetentionSource } from "./retention-source.js";

export class InMemoryHouseholdInvitationRepository implements IHouseholdInvitationRepository, SnapshotCapable {
    private readonly store = new MemoryStore<HouseholdInvitation>();

    readonly retention: RetentionSource<HouseholdInvitation> = {
        rows: () => this.store.values(),
        remove: (rows) => {
            for (const row of rows) this.store.remove(row.id);
        },
    };

    insert(invitation: HouseholdInvitation): Promise<void> {
        if (this.store.values().some((row) => row.id === invitation.id || row.codeHash === invitation.codeHash)) {
            return Promise.reject(new UniqueConstraintViolationError("household invitation already exists"));
        }
        this.store.set(invitation.id, invitation);
        return Promise.resolve();
    }

    findByCodeHash(codeHash: string): Promise<HouseholdInvitation | null> {
        return Promise.resolve(this.store.values().find((row) => row.codeHash === codeHash) ?? null);
    }

    findById(id: string): Promise<HouseholdInvitation | null> {
        return Promise.resolve(this.store.get(id.toLowerCase()) ?? null);
    }

    findPendingByGroup(groupId: string, now: Date): Promise<HouseholdInvitation[]> {
        return Promise.resolve(
            this.store
                .values()
                .filter((row) => row.groupId === groupId && row.isPending(now))
                .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id)),
        );
    }

    save(invitation: HouseholdInvitation): Promise<void> {
        this.store.set(invitation.id, invitation);
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
