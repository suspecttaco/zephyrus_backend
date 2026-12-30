import { In } from "typeorm";
import type { InstallmentPurchase } from "../../domain/entities/installment-purchase.js";
import type {
    DueChargeQuery,
    IInstallmentPurchaseRepository,
    InstallmentPurchaseCount,
    InstallmentPurchaseSearchQuery,
    InstallmentPurchaseSortField,
} from "../../domain/repositories/installment-purchase-repository.js";
import { civilToIso } from "../../domain/civil-date.js";
import type { Page } from "../../domain/repositories/pagination.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { applyCategoryFilter } from "./personal-category-filter.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toPurchase, toPurchaseRow } from "./row-mappers.js";
import { installmentPurchaseSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Readonly<Record<Exclude<InstallmentPurchaseSortField, "nextChargeDate">, string>> = {
    id: "p.id",
    createdAt: "p.created_at",
    startDate: "p.start_date",
    totalAmountInCents: "p.total_amount_cents",
    monthlyPaymentInCents: "p.monthly_payment_cents",
};

export class PostgresInstallmentPurchaseRepository
    extends PostgresRepository
    implements IInstallmentPurchaseRepository
{
    findById(id: string): Promise<InstallmentPurchase | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager.getRepository(installmentPurchaseSchema).findOne({ where: { id } });
            return row ? toPurchase(row) : null;
        });
    }

    findByIdForUpdate(id: string): Promise<InstallmentPurchase | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(installmentPurchaseSchema)
                .createQueryBuilder("p")
                .where("p.id = :id", { id })
                .setLock("pessimistic_write")
                .getOne();
            return row ? toPurchase(row) : null;
        });
    }

    findByAccount(accountId: string): Promise<InstallmentPurchase[]> {
        if (!isUuid(accountId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(installmentPurchaseSchema)
                .find({ where: { account_id: accountId }, order: { seq: "ASC" } });
            return rows.map(toPurchase);
        });
    }

    findActiveByAccounts(accountIds: readonly string[]): Promise<InstallmentPurchase[]> {
        const valid = accountIds.filter(isUuid);
        if (valid.length === 0) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(installmentPurchaseSchema)
                .createQueryBuilder("p")
                .where("p.account_id = ANY(:accountIds::uuid[])", { accountIds: valid })
                .andWhere("p.active = true")
                .orderBy("p.account_id", "ASC")
                .addOrderBy("p.created_at", "ASC")
                .addOrderBy("p.id", "ASC")
                .getMany();
            return rows.map(toPurchase);
        });
    }

    findDueForCharge(query: DueChargeQuery): Promise<InstallmentPurchase[]> {
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(installmentPurchaseSchema)
                .createQueryBuilder("p")
                .where("p.active = true");
            const due = civilToIso(query.today);
            if (query.includeUnscheduled === true) {
                builder.andWhere("(p.next_charge_date IS NULL OR p.next_charge_date <= :due)", { due });
            } else {
                builder.andWhere("p.next_charge_date <= :due", { due });
            }
            if (query.afterId !== null) {
                if (!isUuid(query.afterId)) return [];
                builder.andWhere("p.id > :afterId", { afterId: query.afterId });
            }
            const rows = await builder.orderBy("p.id", "ASC").limit(query.limit).getMany();
            return rows.map(toPurchase);
        });
    }

    countByAccounts(accountIds: readonly string[]): Promise<InstallmentPurchaseCount[]> {
        const valid = accountIds.filter(isUuid);
        if (valid.length === 0) return Promise.resolve([]);
        return this.guard(async () => {
            const rows: { account_id: string; active: boolean; count: string }[] = await this.manager
                .getRepository(installmentPurchaseSchema)
                .createQueryBuilder("p")
                .select("p.account_id", "account_id")
                .addSelect("p.active", "active")
                .addSelect("count(*)", "count")
                .where("p.account_id = ANY(:accountIds::uuid[])", { accountIds: valid })
                .groupBy("p.account_id")
                .addGroupBy("p.active")
                .getRawMany();
            return rows.map((row) => ({ accountId: row.account_id, active: row.active, count: Number(row.count) }));
        });
    }

    countActiveByCategory(accountIds: readonly string[], category: string): Promise<number> {
        const valid = accountIds.filter(isUuid);
        if (valid.length === 0) return Promise.resolve(0);
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(installmentPurchaseSchema)
                .createQueryBuilder("p")
                .where("p.account_id = ANY(:accountIds::uuid[])", { accountIds: valid })
                .andWhere("p.active = true");
            applyCategoryFilter(builder, "p", category);
            return builder.getCount();
        });
    }

    search(query: InstallmentPurchaseSearchQuery): Promise<Page<InstallmentPurchase>> {
        const valid = query.accountIds.filter(isUuid);
        if (valid.length === 0) return Promise.resolve({ items: [], total: 0 });
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(installmentPurchaseSchema)
                .createQueryBuilder("p")
                .where("p.account_id = ANY(:accountIds::uuid[])", { accountIds: valid });
            if (query.active !== undefined) builder.andWhere("p.active = :active", { active: query.active });
            const sortBy = query.sortBy ?? "createdAt";
            const order = query.order ?? "desc";
            if (sortBy === "nextChargeDate") {
                // Clave de vigentes primero y nulos al final en asc; en desc el inverso exacto.
                const asc = order === "asc";
                builder
                    .orderBy("p.active", asc ? "DESC" : "ASC")
                    .addOrderBy("p.next_charge_date", asc ? "ASC" : "DESC", asc ? "NULLS LAST" : "NULLS FIRST")
                    .addOrderBy("p.created_at", asc ? "ASC" : "DESC")
                    .addOrderBy("p.seq", asc ? "ASC" : "DESC");
            } else {
                applyOrder(builder, SORT_COLUMNS[sortBy], "p.seq", order);
            }
            return pageWithTotal(builder, query, toPurchase);
        });
    }

    save(purchase: InstallmentPurchase): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(installmentPurchaseSchema).upsert(toPurchaseRow(purchase), ["id"]);
        });
    }

    deleteByAccounts(accountIds: readonly string[]): Promise<void> {
        const ids = accountIds.filter(isUuid);
        if (ids.length === 0) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(installmentPurchaseSchema).delete({ account_id: In(ids) });
        });
    }
}
