import { defineRaceControls, defineRaceScenarios } from "../support/race-scenarios.js";
import { postgresRaceBackend } from "../support/race-postgres-backend.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";

const backend = postgresRaceBackend(async () => {
    const dataSource = await openTestDataSource();
    await resetTables(dataSource);
    return dataSource;
});

defineRaceScenarios("postgres", backend);
defineRaceControls("postgres", backend);
