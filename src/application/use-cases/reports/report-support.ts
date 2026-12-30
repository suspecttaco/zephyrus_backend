import { UnprocessableEntityError } from "../../../domain/errors.js";
import { MAX_REPORT_FACTS } from "../../report-period.js";

// Se piden maxFacts + 1 filas para distinguir «justo el tope» de «lo excede» sin contar aparte.
export function factLimit(maxFacts: number): number {
    return maxFacts + 1;
}

export function assertWithinFactLimit(facts: readonly unknown[], maxFacts: number = MAX_REPORT_FACTS): void {
    if (facts.length > maxFacts) throw new UnprocessableEntityError("report_too_large");
}
