import { PurgeExpiredRefreshSessions } from "../../../application/use-cases/auth/purge-expired-sessions.js";
import { describeFailure } from "../../describe-failure.js";
import { loadPersistenceConfig } from "../../persistence-config.js";
import { createPersistence } from "../../persistence.js";

export interface PurgeCliIo {
    out: (line: string) => void;
    err: (line: string) => void;
}

export interface PurgeCliDeps {
    createPersistence: typeof createPersistence;
    now: () => Date;
}

const REAL_DEPS: PurgeCliDeps = { createPersistence, now: () => new Date() };
const LABEL = "sessions:purge";

// Una sola pasada, como notifications:cutoffs. La salida es una línea JSON sin datos personales: solo un contador.
export async function runPurgeCli(
    env: NodeJS.ProcessEnv,
    io: PurgeCliIo,
    deps: PurgeCliDeps = REAL_DEPS,
): Promise<number> {
    let config;
    try {
        config = loadPersistenceConfig(env);
    } catch (error) {
        io.err(`${LABEL}: ${describeFailure(error)}`);
        return 1;
    }
    if (config.driver === "memory") {
        io.err(
            `${LABEL}: PERSISTENCE_DRIVER resolves to memory: there are no stored sessions. Set PERSISTENCE_DRIVER=postgres.`,
        );
        return 1;
    }
    let persistence;
    try {
        persistence = await deps.createPersistence(config);
    } catch (error) {
        io.err(`${LABEL}: ${describeFailure(error)}`);
        return 1;
    }
    try {
        const { deleted } = await new PurgeExpiredRefreshSessions(
            persistence.refreshSessionRepository,
            deps.now,
        ).execute();
        io.out(JSON.stringify({ command: LABEL, deleted }));
        return 0;
    } catch (error) {
        io.err(`${LABEL}: ${describeFailure(error)}`);
        return 1;
    } finally {
        await persistence.close().catch(() => undefined);
    }
}
