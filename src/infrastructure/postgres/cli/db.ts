import type { DataSource } from "typeorm";
import { describeFailure } from "../../describe-failure.js";
import { loadPostgresConfig } from "../../persistence-config.js";
import type { PasswordHasher } from "../../../application/password-hasher.js";
import { createBcryptPasswordHasher } from "../../security/bcrypt-password-hasher.js";
import { loadPasswordHashingConfig } from "../../security/password-hashing-config.js";
import { assertSeedAllowed, loadSeedConfig, seedDevelopmentData } from "../../seed/development-seed.js";
import { createDataSource } from "../data-source.js";
import { createPostgresRepositories } from "../index.js";
import { assertSchemaUpToDate, listMigrations, migrateToLatest, revertLastMigration } from "../migrator.js";
import { translatePersistenceError } from "../postgres-error-translator.js";

const COMMANDS = ["migrate", "rollback", "status", "seed"] as const;
type Command = (typeof COMMANDS)[number];

const USAGE = `usage: db <${COMMANDS.join("|")}>`;
const DESTRUCTIVE: readonly Command[] = ["rollback", "seed"];
// El candado y la migración necesitan cada uno su conexión.
const MIN_POOL = 2;

function isCommand(value: string | undefined): value is Command {
    return COMMANDS.some((command) => command === value);
}

interface SeedInputs {
    password: string;
    passwordHasher: PasswordHasher;
}

async function run(command: Command, dataSource: DataSource, seedInputs: SeedInputs | undefined): Promise<void> {
    if (command === "migrate") {
        const applied = await migrateToLatest(dataSource);
        console.log(applied.length > 0 ? `applied: ${applied.join(", ")}` : "database schema is up to date");
    } else if (command === "rollback") {
        const reverted = await revertLastMigration(dataSource);
        console.log(reverted === null ? "nothing to revert" : `reverted: ${reverted}`);
    } else if (command === "status") {
        for (const migration of await listMigrations(dataSource)) {
            console.log(`${migration.applied ? "[x]" : "[ ]"} ${migration.name}`);
        }
    } else if (seedInputs) {
        await assertSchemaUpToDate(dataSource);
        const { users } = await seedDevelopmentData({ ...createPostgresRepositories(dataSource), ...seedInputs });
        const labels = users.map((user) => `${user.email.split("@")[0]} ${user.id} (${user.role})`);
        console.log(`seeded: ${labels.join(", ")}`);
    }
}

export async function main(argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
    const command = argv[0];
    if (!isCommand(command)) {
        console.error(USAGE);
        return 2;
    }

    let dataSource: DataSource | undefined;
    try {
        if (DESTRUCTIVE.includes(command)) assertSeedAllowed(env);
        const config = loadPostgresConfig(env);
        const seedInputs =
            command === "seed"
                ? {
                      password: loadSeedConfig(env).password,
                      passwordHasher: createBcryptPasswordHasher(loadPasswordHashingConfig(env)),
                  }
                : undefined;
        dataSource = createDataSource({
            ...config,
            poolMax: Math.max(config.poolMax, MIN_POOL),
            applicationName: "zephyrus-cli",
        });
        try {
            await dataSource.initialize();
        } catch (error) {
            throw translatePersistenceError(error);
        }
        try {
            await run(command, dataSource, seedInputs);
        } catch (error) {
            throw translatePersistenceError(error);
        }
        return 0;
    } catch (error) {
        console.error(`[db] ${command} failed: ${describeFailure(error)}`);
        return 1;
    } finally {
        if (dataSource?.isInitialized) await dataSource.destroy();
    }
}

process.exitCode = await main(process.argv.slice(2), process.env);
