import { createBcryptPasswordHasher } from "../../src/infrastructure/security/bcrypt-password-hasher.js";
import { loadPasswordHashingConfig } from "../../src/infrastructure/security/password-hashing-config.js";
import { openPerfDataSource, resolvePerfDatabase } from "./database.js";
import { isPerfProfile, PERF_ADMIN_EMAIL, PROFILES, seedSynthetic, type PerfProfile } from "./synthetic-data.js";

function parseProfile(argv: readonly string[]): PerfProfile {
    const index = argv.indexOf("--profile");
    const value = index === -1 ? "standard" : (argv[index + 1] ?? "");
    if (!isPerfProfile(value)) throw new Error(`unknown profile; use one of: ${Object.keys(PROFILES).join(", ")}`);
    return value;
}

async function main(): Promise<void> {
    const target = resolvePerfDatabase(process.env);
    const password = process.env.PERF_USER_PASSWORD;
    if (password === undefined || password === "") throw new Error("PERF_USER_PASSWORD is required");
    const profile = parseProfile(process.argv.slice(2));
    const passwordHash = await createBcryptPasswordHasher(loadPasswordHashingConfig(process.env)).hash(password);
    const dataSource = await openPerfDataSource({ migrate: true });
    try {
        const started = performance.now();
        const fixtures = await seedSynthetic(dataSource, profile, { passwordHash });
        const seconds = ((performance.now() - started) / 1000).toFixed(1);
        console.log(
            `seeded profile ${profile} into ${target.database} in ${seconds}s; hot group ${fixtures.hotGroupId}, admin ${PERF_ADMIN_EMAIL}`,
        );
    } finally {
        await dataSource.destroy();
    }
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
});
