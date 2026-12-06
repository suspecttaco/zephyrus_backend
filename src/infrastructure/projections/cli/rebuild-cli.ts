import { HouseholdProjectionRunner } from "../../../application/projections/household-projection-runner.js";
import { describeFailure } from "../../describe-failure.js";
import { loadPersistenceConfig } from "../../persistence-config.js";
import { createPersistence } from "../../persistence.js";
import { loadProjectionConfig } from "../projection-config.js";

export interface CliIo {
    out: (line: string) => void;
    err: (line: string) => void;
}

// Sale 0 al reconstruir; configuración inválida, persistencia en memoria o base inaccesible dan 1 sin tocar nada.
export interface RebuildCliDeps {
    createPersistence: typeof createPersistence;
}

const REAL_DEPS: RebuildCliDeps = { createPersistence };

export async function runRebuildCli(
    env: NodeJS.ProcessEnv,
    io: CliIo,
    deps: RebuildCliDeps = REAL_DEPS,
): Promise<number> {
    let projectionConfig;
    let persistenceConfig;
    try {
        projectionConfig = loadProjectionConfig(env);
        persistenceConfig = loadPersistenceConfig(env);
    } catch (error) {
        io.err(`projections:rebuild: ${describeFailure(error)}`);
        return 1;
    }
    if (persistenceConfig.driver === "memory") {
        io.err(
            "projections:rebuild: PERSISTENCE_DRIVER resolves to memory: there is no durable log to rebuild from. Set PERSISTENCE_DRIVER=postgres.",
        );
        return 1;
    }

    let persistence;
    try {
        persistence = await deps.createPersistence(persistenceConfig);
    } catch (error) {
        io.err(`projections:rebuild: ${describeFailure(error)}`);
        return 1;
    }
    try {
        const runner = new HouseholdProjectionRunner({
            events: persistence.eventRepository,
            projection: persistence.householdProjectionRepository,
            unitOfWork: persistence.unitOfWork,
            batchSize: projectionConfig.batchSize,
            log: (message, meta) => {
                io.err(`${message} ${JSON.stringify(meta)}`);
            },
        });
        const { applied, checkpoint } = await runner.rebuild();
        io.out(`projections:rebuild: applied=${String(applied)} checkpoint=${String(checkpoint)}`);
        return 0;
    } catch (error) {
        io.err(`projections:rebuild: ${describeFailure(error)}`);
        return 1;
    } finally {
        await persistence.close();
    }
}
