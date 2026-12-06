import { test } from "node:test";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { seedFixtures } from "./contracts/fixtures.js";
import { assertReportsTranscript, recordReportsTranscript } from "./contracts/reports-http-parity.js";

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

void test("R1/R2/R4/R6: el recorrido de reportes sobre memoria responde las cifras, codigos y privacidad esperados", async () => {
    assertReportsTranscript(await recordReportsTranscript(memoryBackend));
});
