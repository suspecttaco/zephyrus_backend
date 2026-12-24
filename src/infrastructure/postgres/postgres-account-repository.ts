import type { Account } from "../../domain/entities/account.js";
import { AccountType } from "../../domain/enums.js";
import {
    assertCutOffBatchQuery,
    type CutOffAccountBatchQuery,
    type IAccountRepository,
} from "../../domain/repositories/account-repository.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toAccount, toAccountRow } from "./row-mappers.js";
import { accountSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

export class PostgresAccountRepository extends PostgresRepository implements IAccountRepository {
    findById(id: string): Promise<Account | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager.getRepository(accountSchema).findOne({ where: { id } });
            return row ? toAccount(row) : null;
        });
    }

    findByUser(userId: string): Promise<Account[]> {
        if (!isUuid(userId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(accountSchema)
                .find({ where: { user_id: userId }, order: { seq: "ASC" } });
            return rows.map(toAccount);
        });
    }

    // Uno a uno y ascendente: PostgreSQL no garantiza que un FOR UPDATE multifila bloquee en el orden del ORDER BY.
    findForUpdate(ids: readonly string[]): Promise<Account[]> {
        const wanted = [...new Set(ids.map((id) => id.toLowerCase()))].filter(isUuid).sort();
        return this.guard(async () => {
            const found: Account[] = [];
            for (const id of wanted) {
                const row = await this.manager
                    .getRepository(accountSchema)
                    .createQueryBuilder("a")
                    .where("a.id = :id", { id })
                    .setLock("pessimistic_write")
                    .getOne();
                if (row) found.push(toAccount(row));
            }
            return found;
        });
    }

    findCreditWithCutOff(query: CutOffAccountBatchQuery): Promise<Account[]> {
        assertCutOffBatchQuery(query, isUuid);
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(accountSchema)
                .createQueryBuilder("a")
                .where("a.type = :type AND a.cut_off_day IS NOT NULL", { type: AccountType.CREDIT });
            if (query.afterId !== null) builder.andWhere("a.id > :afterId", { afterId: query.afterId });
            const rows = await builder.orderBy("a.id", "ASC").limit(query.limit).getMany();
            return rows.map(toAccount);
        });
    }

    findOwnerIds(accountIds: readonly string[]): Promise<Map<string, string>> {
        const ids = [...new Set(accountIds.filter(isUuid))];
        if (ids.length === 0) return Promise.resolve(new Map<string, string>());
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(accountSchema)
                .createQueryBuilder("a")
                .select("a.id", "id")
                .addSelect("a.user_id", "userId")
                .where("a.id = ANY(:ids)", { ids })
                .getRawMany<{ id: string; userId: string }>();
            return new Map<string, string>(rows.map((row) => [row.id, row.userId]));
        });
    }

    deleteByUser(userId: string): Promise<void> {
        if (!isUuid(userId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(accountSchema).delete({ user_id: userId });
        });
    }

    save(account: Account): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(accountSchema).upsert(toAccountRow(account), ["id"]);
        });
    }

    delete(id: string): Promise<void> {
        if (!isUuid(id)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(accountSchema).delete({ id });
        });
    }
}
