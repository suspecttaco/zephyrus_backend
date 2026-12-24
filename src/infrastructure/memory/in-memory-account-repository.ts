import type { Account } from "../../domain/entities/account.js";
import { AccountType } from "../../domain/enums.js";
import { isUuid } from "../../domain/identifiers.js";
import {
    assertCutOffBatchQuery,
    type CutOffAccountBatchQuery,
    type IAccountRepository,
} from "../../domain/repositories/account-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";

export class InMemoryAccountRepository implements IAccountRepository, SnapshotCapable {
    private readonly store = new MemoryStore<Account>();

    findById(id: string): Promise<Account | null> {
        const account = this.store.get(id);
        return Promise.resolve(account ? account.clone() : null);
    }

    findByUser(userId: string): Promise<Account[]> {
        return Promise.resolve(
            this.store
                .values()
                .filter((account) => account.userId === userId)
                .map((account) => account.clone()),
        );
    }

    // La exclusión la da MemoryUnitOfWork: aquí basta con devolver el estado vigente en el orden del contrato.
    findForUpdate(ids: readonly string[]): Promise<Account[]> {
        const wanted = [...new Set(ids.map((id) => id.toLowerCase()))].sort();
        const found: Account[] = [];
        for (const id of wanted) {
            const account = this.store.get(id);
            if (account) found.push(account.clone());
        }
        return Promise.resolve(found);
    }

    findCreditWithCutOff(query: CutOffAccountBatchQuery): Promise<Account[]> {
        assertCutOffBatchQuery(query, isUuid);
        const after = query.afterId === null ? null : query.afterId.toLowerCase();
        return Promise.resolve(
            this.store
                .values()
                .filter(
                    (account) =>
                        account.type === AccountType.CREDIT &&
                        account.cutOffDay !== null &&
                        (after === null || account.id.toLowerCase() > after),
                )
                .sort((a, b) => (a.id.toLowerCase() < b.id.toLowerCase() ? -1 : 1))
                .slice(0, query.limit)
                .map((account) => account.clone()),
        );
    }

    findOwnerIds(accountIds: readonly string[]): Promise<Map<string, string>> {
        const owners = new Map<string, string>();
        for (const id of accountIds) {
            const account = this.store.get(id.toLowerCase());
            if (account) owners.set(account.id, account.userId);
        }
        return Promise.resolve(owners);
    }

    save(account: Account): Promise<void> {
        this.store.set(account.id, account);
        return Promise.resolve();
    }

    delete(id: string): Promise<void> {
        this.store.remove(id);
        return Promise.resolve();
    }

    deleteByUser(userId: string): Promise<void> {
        for (const account of this.store.values()) if (account.userId === userId) this.store.remove(account.id);
        return Promise.resolve();
    }

    snapshot(): void {
        this.store.snapshot();
    }

    rollback(): void {
        this.store.rollback();
    }
}
