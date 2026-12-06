import { CrossBalance } from "../../domain/entities/cross-balance.js";
import { byPair, type CrossBalanceDelta } from "../../domain/cross-balance-deltas.js";
import type { CrossBalancePair, ICrossBalanceRepository } from "../../domain/repositories/cross-balance-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";

export class InMemoryCrossBalanceRepository implements ICrossBalanceRepository, SnapshotCapable {
    private readonly store = new MemoryStore<CrossBalance>();

    findByGroup(groupId: string): Promise<CrossBalance[]> {
        return Promise.resolve(this.store.values().filter((balance) => balance.groupId === groupId.toLowerCase()));
    }

    lockGroup(): Promise<void> {
        return Promise.resolve();
    }

    findPairsForUpdate(groupId: string, pairs: readonly CrossBalancePair[]): Promise<CrossBalance[]> {
        const wanted = new Set(pairs.map((pair) => `${pair.userAId}|${pair.userBId}`));
        const rows = this.store
            .values()
            .filter((row) => row.groupId === groupId.toLowerCase() && wanted.has(`${row.userAId}|${row.userBId}`));
        return Promise.resolve(rows.sort((left, right) => byPair(left, right)));
    }

    applyDeltas(groupId: string, deltas: readonly CrossBalanceDelta[]): Promise<void> {
        const group = groupId.toLowerCase();
        const ordered = [...deltas].sort(byPair);
        for (const delta of ordered) {
            const key = `${group}|${delta.userAId}|${delta.userBId}`;
            const current = this.store.get(key);
            const amount = current ? current.amount.add(delta.amount) : delta.amount;
            this.store.set(
                key,
                CrossBalance.create({ groupId: group, userAId: delta.userAId, userBId: delta.userBId, amount }),
            );
        }
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
