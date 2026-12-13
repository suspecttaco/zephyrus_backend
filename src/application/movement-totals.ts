import type { Movement } from "../domain/entities/movement.js";
import type {
    IMovementRepository,
    MovementListFilter,
    MovementTotals,
} from "../domain/repositories/movement-repository.js";
import type { Page } from "../domain/repositories/pagination.js";

export interface MovementTotalsView extends MovementTotals {
    netInCents: number;
}

export interface MovementListResult {
    page: Page<Movement>;
    totals?: MovementTotalsView;
}

// Solo los campos del filtro: la paginación y el orden no entran en los totales.
function filterOf(query: MovementListFilter): MovementListFilter {
    return { type: query.type, category: query.category, from: query.from, to: query.to, q: query.q };
}

// Una sola consulta agregada; `total` pasa a ser la suma de los conteos para que ambos números coincidan siempre.
export async function withTotals(
    repository: IMovementRepository,
    accountIds: readonly string[],
    query: MovementListFilter,
    page: Page<Movement>,
): Promise<MovementListResult> {
    const totals = await repository.totals(accountIds, filterOf(query));
    return {
        page: { items: page.items, total: totals.incomeCount + totals.expenseCount + totals.transferCount },
        totals: { ...totals, netInCents: totals.incomeInCents - totals.expenseInCents },
    };
}
