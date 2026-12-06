import type { DataSource } from "typeorm";
import { createStatementRecorder, type StatementRecorder } from "../../scripts/perf/database.js";
import { observe, type ObservedBackend } from "../../scripts/perf/explain-engine.js";
import { seedSynthetic, type PerfFixtures, type PerfProfile } from "../../scripts/perf/synthetic-data.js";
import { fastPasswordHasher } from "./hasher-support.js";
import { connectTestDataSource, openTestDataSource } from "../integration/postgres-test-support.js";

export interface SeededPerf {
    dataSource: DataSource;
    observedSource: DataSource;
    recorder: StatementRecorder;
    backend: ObservedBackend;
    fixtures: PerfFixtures;
    close(): Promise<void>;
}

export const PERF_TEST_PASSWORD = "Perf-only-Passw0rd";

export async function openSeededPerf(profile: PerfProfile = "ci"): Promise<SeededPerf> {
    const dataSource = await openTestDataSource();
    const passwordHash = await fastPasswordHasher().hash(PERF_TEST_PASSWORD);
    const fixtures = await seedSynthetic(dataSource, profile, { passwordHash });
    const recorder = createStatementRecorder();
    const observedSource = await connectTestDataSource({ logging: ["query"], logger: recorder.logger });
    return {
        dataSource,
        observedSource,
        recorder,
        backend: observe(observedSource, recorder),
        fixtures,
        async close() {
            await observedSource.destroy();
            await dataSource.destroy();
        },
    };
}
