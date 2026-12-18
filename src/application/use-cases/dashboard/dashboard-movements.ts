import type { CivilDate } from "../../../domain/civil-date.js";
import type { MovementTotalsView } from "../../movement-totals.js";
import { monthRange } from "../../month-range.js";
import type { AllMovementsResult, ListAllMovements } from "../list-all-movements.js";
import type { RequestContext } from "../../request-context.js";

export interface DashboardMovements {
    recent: AllMovementsResult;
    monthTotals: MovementTotalsView;
}

const EMPTY_TOTALS: MovementTotalsView = {
    incomeInCents: 0,
    expenseInCents: 0,
    transferInCents: 0,
    netInCents: 0,
    incomeCount: 0,
    expenseCount: 0,
    transferCount: 0,
};

// Las fronteras del mes salen de la zona del usuario: un movimiento cerca de la medianoche cuenta en el mes civil correcto.
export async function loadDashboardMovements(
    listAllMovements: Pick<ListAllMovements, "execute">,
    input: { context: RequestContext; recentLimit: number; today: CivilDate; now: Date; zone: string },
): Promise<DashboardMovements> {
    const { from, to } = monthRange({ year: input.today.year, month: input.today.month }, input.now, input.zone);
    const [recent, month] = await Promise.all([
        listAllMovements.execute({
            context: input.context,
            query: { page: 1, limit: input.recentLimit, sortBy: "date", order: "desc" },
        }),
        listAllMovements.execute({
            context: input.context,
            query: { page: 1, limit: 1, sortBy: "date", order: "desc", from, to },
            includeTotals: true,
        }),
    ]);
    return { recent, monthTotals: month.totals ?? EMPTY_TOTALS };
}
