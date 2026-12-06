import { describeFailure } from "../../src/infrastructure/describe-failure.js";
import { createPersistence } from "../../src/infrastructure/persistence.js";
import { installProcessHandlers } from "../../src/infrastructure/process-handlers.js";
import { createShutdown } from "../../src/infrastructure/shutdown.js";

const mode = process.argv[2];
const SECRET = "SECRETSENTINEL";

const persistence = await createPersistence({
    driver: "postgres",
    databaseUrl: process.env.DATABASE_URL ?? "",
    poolMax: 2,
    connectTimeoutMs: 3000,
    applicationName: "zephyrus-process-handlers",
});
const shutdown = createShutdown({
    label: "child",
    steps: [{ name: "database", run: () => persistence.close() }],
    forcedExitMs: 5000,
    exit: (code) => process.exit(code),
    describe: describeFailure,
});
installProcessHandlers({ shutdown, exit: (code) => process.exit(code) });
await persistence.ping();
console.log("ready");

setTimeout(() => {
    if (mode === "throw") throw new TypeError("boom");
    void Promise.reject(new Error(`rejected postgres://user:${SECRET}@db.internal/x`));
}, 50);
