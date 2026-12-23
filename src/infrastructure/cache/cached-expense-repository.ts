import type { Expense } from "../../domain/entities/expense.js";
import type { Page, ReadOptions } from "../../domain/repositories/pagination.js";
import type {
    ExpenseRange,
    ExpenseSearchQuery,
    ExpenseSumFilter,
    IExpenseRepository,
} from "../../domain/repositories/expense-repository.js";
import type { CacheInvalidator } from "./cache-invalidator.js";
import type { CachedReader } from "./cached-reader.js";
import { expensePageCodec, sumCodec } from "./entity-codecs.js";
import { groupScope } from "./scopes.js";

export class CachedExpenseRepository implements IExpenseRepository {
    constructor(
        private readonly inner: IExpenseRepository,
        private readonly reader: CachedReader,
        private readonly invalidator: CacheInvalidator,
        private readonly ttlMs: number,
    ) {}

    findById(id: string, options?: ReadOptions): Promise<Expense | null> {
        return this.inner.findById(id, options);
    }

    sumAmounts(filter: ExpenseSumFilter): Promise<number> {
        // Mismo alcance que las páginas: toda escritura que invalida la lista invalida también su total.
        return this.reader.read({
            entity: "expense",
            scope: groupScope("exp", filter.groupId),
            query: { ...filter, aggregate: "sum" },
            ttlMs: this.ttlMs,
            codec: sumCodec,
            load: () => this.inner.sumAmounts(filter),
            auxiliary: true,
        });
    }

    listByGroup(groupId: string, range?: ExpenseRange): Promise<Expense[]> {
        return this.inner.listByGroup(groupId, range);
    }

    listInvolving(groupId: string, userId: string): Promise<Expense[]> {
        return this.inner.listInvolving(groupId, userId);
    }

    search(query: ExpenseSearchQuery): Promise<Page<Expense>> {
        return this.reader.read({
            entity: "expense",
            scope: query.includeDeleted === true ? undefined : groupScope("exp", query.groupId),
            query,
            ttlMs: this.ttlMs,
            codec: expensePageCodec,
            load: () => this.inner.search(query),
        });
    }

    nextFolio(groupId: string): Promise<number> {
        return this.inner.nextFolio(groupId);
    }

    async save(expense: Expense): Promise<void> {
        await this.inner.save(expense);
        await this.invalidateGroup(expense.groupId);
    }

    async softDelete(id: string, at: Date): Promise<boolean> {
        // softDelete no recibe el hogar: se resuelve antes de borrar para saber qué alcance invalidar.
        const current = await this.inner.findById(id, { includeDeleted: true });
        const deleted = await this.inner.softDelete(id, at);
        if (deleted && current) await this.invalidateGroup(current.groupId);
        return deleted;
    }

    // Los reportes del hogar dependen de los gastos, así que comparten la invalidación de la lista.
    private async invalidateGroup(groupId: string): Promise<void> {
        await this.invalidator.invalidate(`exp:${groupId}`);
        await this.invalidator.invalidate(`rep:${groupId}`);
    }
}
