import { DomainEventBus } from "../../src/application/domain-event-bus.js";
import { HouseholdProjectionRunner } from "../../src/application/projections/household-projection-runner.js";
import type { ProjectionRunnerOptions } from "../../src/application/projections/household-projection-runner.js";
import type { MemoryRepositories } from "../helpers.js";
import { withEntities } from "./entities-support.js";
import type { EntitiesApp } from "./entities-support.js";

export type RunnerTuning = Partial<Omit<ProjectionRunnerOptions, "events" | "projection" | "unitOfWork">>;

export function newRunner(repos: MemoryRepositories, tuning: RunnerTuning = {}): HouseholdProjectionRunner {
    return new HouseholdProjectionRunner({
        events: repos.eventRepository,
        projection: repos.householdProjectionRepository,
        unitOfWork: repos.unitOfWork,
        ...tuning,
    });
}

// La app real con su runner inyectado (y el bus compartido) para esperar la proyeccion con idle().
export async function withProjection(
    run: (app: EntitiesApp, runner: HouseholdProjectionRunner) => Promise<void>,
    tuning: RunnerTuning = {},
): Promise<void> {
    let runner: HouseholdProjectionRunner | undefined;
    await withEntities(
        async (app) => {
            if (!runner) throw new Error("runner was not built");
            await run(app, runner);
        },
        (repos) => {
            runner = newRunner(repos, tuning);
            return { eventBus: new DomainEventBus(), projectionRunner: runner };
        },
    );
}
