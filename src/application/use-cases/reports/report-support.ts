import { UnprocessableEntityError } from "../../../domain/errors.js";
import type { IExpenseCategoryRepository } from "../../../domain/repositories/expense-category-repository.js";
import { MAX_REPORT_FACTS } from "../../report-period.js";

// Se piden maxFacts + 1 filas para distinguir «justo el tope» de «lo excede» sin contar aparte.
export function factLimit(maxFacts: number): number {
    return maxFacts + 1;
}

export function assertWithinFactLimit(facts: readonly unknown[], maxFacts: number = MAX_REPORT_FACTS): void {
    if (facts.length > maxFacts) throw new UnprocessableEntityError("report_too_large");
}

const UNKNOWN_CATEGORY = "Unknown";

// Los nombres se resuelven fuera del pool y de la caché de reportes: renombrar una categoría no la invalida.
export async function categoryNames(
    categories: Pick<IExpenseCategoryRepository, "findById">,
    ids: Iterable<string>,
): Promise<Map<string, string>> {
    const distinct = [...new Set(ids)];
    const found = await Promise.all(distinct.map((id) => categories.findById(id)));
    return new Map(distinct.map((id, index) => [id, found[index]?.name ?? UNKNOWN_CATEGORY]));
}
