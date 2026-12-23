import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataSource } from "typeorm";
import { toolAvailable } from "../support/external-tools.js";
import { createPostgresBackend, openTestDataSource, resolveTestDatabase } from "./postgres-test-support.js";

const SCRIPT = new URL("../../scripts/backup/pg-backup.sh", import.meta.url).pathname;
const SENTINEL_PASSWORD = "sentinel-password-do-not-log";
const MIN_PG_DUMP_MAJOR = 16;

function missingTool(): string | undefined {
    const missing = ["pg_dump", "pg_restore", "psql", "createdb", "dropdb"].filter((tool) => !toolAvailable(tool));
    if (missing.length > 0) return `herramientas ausentes: ${missing.join(", ")}`;
    const version = spawnSync("pg_dump", ["--version"], { encoding: "utf8" }).stdout;
    const major = Number(/PostgreSQL\)\s+(\d+)/.exec(version)?.[1] ?? 0);
    if (major < MIN_PG_DUMP_MAJOR) return `pg_dump menor que ${String(MIN_PG_DUMP_MAJOR)}: ${version.trim()}`;
    return undefined;
}

const SKIP = missingTool();
if (SKIP) console.warn(`db-backup.itest omitida: ${SKIP}`);

const target = resolveTestDatabase();
const connection = new URL(target.url);
const RESTORE_DB = `${target.database.slice(0, -"_test".length)}_restore_test`;

function scriptEnv(extra: Record<string, string> = {}): Record<string, string> {
    return {
        PATH: process.env.PATH ?? "",
        PGHOST: connection.hostname,
        PGPORT: connection.port || "5432",
        PGUSER: decodeURIComponent(connection.username),
        PGPASSWORD: decodeURIComponent(connection.password),
        PGDATABASE: target.database,
        ...extra,
    };
}

function run(args: string[], env: Record<string, string>) {
    const result = spawnSync("sh", [SCRIPT, ...args], { env, encoding: "utf8" });
    return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

function dumps(dir: string): string[] {
    return readdirSync(dir)
        .filter((name) => /^zephyrus-\d{8}T\d{6}Z\.dump$/.test(name))
        .sort();
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function inspect(url: string) {
    const source = new DataSource({ type: "postgres", url, poolSize: 1 });
    await source.initialize();
    try {
        const tables = (
            await source.query<{ tablename: string }[]>(
                "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1",
            )
        ).map((row) => row.tablename);
        const counts: Record<string, number> = {};
        for (const table of tables) {
            const [row] = await source.query<{ n: string }[]>(`SELECT count(*) AS n FROM "${table}"`);
            counts[table] = Number(row.n);
        }
        const indexes = await source.query<{ indexdef: string }[]>(
            "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY indexname",
        );
        const migrations = await source.query<{ name: string }[]>("SELECT name FROM schema_migrations ORDER BY name");
        const names = await source.query<{ name: string }[]>("SELECT name FROM users ORDER BY id");
        return { tables, counts, indexes, migrations, names: names.map((row) => row.name) };
    } finally {
        await source.destroy();
    }
}

function urlFor(database: string): string {
    const url = new URL(target.url);
    url.pathname = `/${database}`;
    return url.toString();
}

void describe("respaldo y restauracion de PostgreSQL", { skip: SKIP }, () => {
    let dir: string;
    let dataSource: DataSource;
    let firstBackup: string;
    let expected: Awaited<ReturnType<typeof inspect>>;

    const env = (extra: Record<string, string> = {}) => scriptEnv({ BACKUP_DIR: dir, ...extra });
    const dropRestore = () => spawnSync("dropdb", ["--if-exists", RESTORE_DB], { env: scriptEnv() });

    before(async () => {
        dir = mkdtempSync(join(tmpdir(), "pg-backup-it-"));
        dataSource = await openTestDataSource();
        await createPostgresBackend(dataSource);
        dropRestore();
        expected = await inspect(target.url);
    });

    after(async () => {
        dropRestore();
        await dataSource.destroy();
        rmSync(dir, { recursive: true, force: true });
    });

    void test("R2 R5: once escribe un .dump 0600 en un directorio 0700, legible y sin la contrasena en la salida", () => {
        const result = run(["once"], env({ PGPASSWORD: scriptEnv().PGPASSWORD, BACKUP_RETENTION_COUNT: "3" }));
        assert.equal(result.code, 0, result.out);
        assert.match(result.out, /backup ok \S+zephyrus-\d{8}T\d{6}Z\.dump \d+/);

        const files = dumps(dir);
        assert.equal(files.length, 1);
        firstBackup = join(dir, files[0]);
        assert.equal(statSync(firstBackup).mode & 0o777, 0o600);
        assert.equal(statSync(dir).mode & 0o777, 0o700);
        assert.ok(statSync(firstBackup).size > 0);
        const list = spawnSync("pg_restore", ["--list", firstBackup], { encoding: "utf8" });
        assert.equal(list.status, 0);
        assert.match(list.stdout, /TABLE DATA public users/);
        assert.equal(readdirSync(dir).filter((name) => name.endsWith(".tmp") || name.endsWith(".err")).length, 0);
    });

    void test("R5: la contrasena centinela no aparece en stdout ni stderr, con exito ni con fallo", () => {
        const sentinelDir = mkdtempSync(join(tmpdir(), "pg-backup-sentinel-"));
        try {
            const wrong = run(["once"], env({ BACKUP_DIR: sentinelDir, PGPASSWORD: SENTINEL_PASSWORD }));
            assert.notEqual(wrong.code, 0);
            assert.doesNotMatch(wrong.out, new RegExp(SENTINEL_PASSWORD));
            const ok = run(["once"], env({ BACKUP_DIR: sentinelDir }));
            assert.equal(ok.code, 0, ok.out);
            const password = scriptEnv().PGPASSWORD;
            if (password) assert.ok(!ok.out.includes(password));
        } finally {
            rmSync(sentinelDir, { recursive: true, force: true });
        }
    });

    void test("R2: con la base inexistente sale distinto de 0, sin .dump ni .tmp nuevos y sin prune", () => {
        const before = readdirSync(dir).sort();
        const result = run(["once"], env({ PGDATABASE: "no_existe_test", BACKUP_RETENTION_COUNT: "1" }));
        assert.notEqual(result.code, 0);
        assert.match(result.out, /backup failed/);
        assert.doesNotMatch(result.out, /prune removed/);
        assert.deepEqual(readdirSync(dir).sort(), before);
        assert.ok(existsSync(firstBackup));
    });

    void test("R3: tras varios respaldos solo quedan los BACKUP_RETENTION_COUNT mas recientes", async () => {
        writeFileSync(join(dir, "notas.txt"), "ajeno");
        for (let i = 0; i < 4; i++) {
            await sleep(1100);
            const result = run(["once"], env({ BACKUP_RETENTION_COUNT: "3" }));
            assert.equal(result.code, 0, result.out);
        }
        const files = dumps(dir);
        assert.equal(files.length, 3);
        assert.ok(!files.includes(firstBackup.split("/").at(-1) ?? ""), "el mas antiguo se descarta");
        assert.ok(existsSync(join(dir, "notas.txt")));
        assert.equal(run(["health"], env({ BACKUP_INTERVAL_SECONDS: "60" })).code, 0);
        firstBackup = join(dir, files[0]);
    });

    void test("R8: loop no termina ante un fallo, lo registra y sale limpio con SIGTERM", async () => {
        const loopDir = mkdtempSync(join(tmpdir(), "pg-backup-loop-"));
        const child = spawn("sh", [SCRIPT, "loop"], {
            env: scriptEnv({ BACKUP_DIR: loopDir, PGDATABASE: "no_existe_test" }),
            stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
        const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
        try {
            for (let waited = 0; !output.includes("backup failed") && waited < 10000; waited += 100) await sleep(100);
            assert.match(output, /backup failed/);
            assert.equal(child.exitCode, null, "el proceso sigue vivo tras el fallo");
            child.kill("SIGTERM");
            assert.equal(await exited, 0);
            assert.match(output, /backup loop stopped/);
            assert.equal(dumps(loopDir).length, 0);
        } finally {
            child.kill("SIGKILL");
            rmSync(loopDir, { recursive: true, force: true });
        }
    });

    void test("R8: SIGTERM justo al lanzar la espera no deja huerfano el sleep", async () => {
        const loopDir = mkdtempSync(join(tmpdir(), "pg-backup-race-"));
        const launch = 'sleep "$BACKUP_INTERVAL_SECONDS" &\n';
        const source = readFileSync(SCRIPT, "utf8");
        assert.ok(source.includes(launch));
        const racing = join(loopDir, "pg-backup.sh");
        // La senal entre el lanzamiento del sleep y la asignacion del pid solo se puede fijar desde el propio script.
        writeFileSync(
            racing,
            source.replace(launch, () => `${launch}        kill -TERM $$\n`),
        );
        const child = spawn("sh", [racing, "loop"], {
            env: scriptEnv({ BACKUP_DIR: loopDir, BACKUP_ON_START: "0" }),
            stdio: ["ignore", "pipe", "pipe"],
            detached: true,
        });
        let output = "";
        child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
        const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
        try {
            const outcome = await Promise.race([closed, sleep(5000).then(() => "colgado")]);
            assert.equal(outcome, 0, output);
            assert.match(output, /backup loop stopped/);
        } finally {
            try {
                if (child.pid) process.kill(-child.pid, "SIGKILL");
            } catch {
                // El grupo ya no existe cuando el script termino limpio.
            }
            rmSync(loopDir, { recursive: true, force: true });
        }
    });

    void test("R6 R7: restore a una base limpia reproduce tablas, indices, conteos y migraciones del respaldo", async () => {
        await sleep(1100);
        const taken = run(["once"], env({ BACKUP_RETENTION_COUNT: "3" }));
        assert.equal(taken.code, 0, taken.out);
        const file = join(dir, dumps(dir).at(-1) ?? "");
        await dataSource.query("UPDATE users SET name = 'cambiado despues del respaldo'");
        assert.notDeepEqual((await inspect(target.url)).names, expected.names);

        const result = run(["restore", file, RESTORE_DB], env());

        assert.equal(result.code, 0, result.out);
        assert.match(result.out, /restore ok/);
        const restored = await inspect(urlFor(RESTORE_DB));
        assert.deepEqual(restored.tables, expected.tables);
        assert.deepEqual(restored.counts, expected.counts);
        assert.deepEqual(restored.indexes, expected.indexes);
        assert.deepEqual(restored.migrations, expected.migrations);
        assert.ok(expected.migrations.length > 0);
        assert.ok(Object.values(restored.counts).some((n) => n > 0));
        assert.deepEqual(restored.names, expected.names);
        assert.ok(!restored.names.includes("cambiado despues del respaldo"));
    });

    void test("R6: restore sobre una base que ya tiene tablas sale con 3 y no la modifica", async () => {
        const before = await inspect(urlFor(RESTORE_DB));
        const file = join(dir, dumps(dir).at(-1) ?? "");
        const result = run(["restore", file, RESTORE_DB], env());
        assert.equal(result.code, 3, result.out);
        assert.deepEqual(await inspect(urlFor(RESTORE_DB)), before);
    });

    void test("R6: restore sobre PGDATABASE sin BACKUP_ALLOW_OVERWRITE sale con 3", () => {
        const file = join(dir, dumps(dir).at(-1) ?? "");
        assert.equal(run(["restore", file, target.database], env()).code, 3);
    });

    void test("R6: restore sobre PGDATABASE con BACKUP_ALLOW_OVERWRITE=1 sigue rechazando una base con tablas", () => {
        const file = join(dir, dumps(dir).at(-1) ?? "");
        assert.equal(run(["restore", file, target.database], env({ BACKUP_ALLOW_OVERWRITE: "1" })).code, 3);
    });

    void test("R6: archivo inexistente sale con 4 y archivo corrupto no crea la base destino", () => {
        const missingTarget = `${RESTORE_DB.slice(0, -"_restore_test".length)}_missing_restore_test`;
        assert.equal(run(["restore", join(dir, "no-existe.dump"), missingTarget], env()).code, 4);

        const corrupt = join(dir, "zephyrus-20200101T000000Z.dump");
        writeFileSync(corrupt, "esto no es un dump");
        const result = run(["restore", corrupt, missingTarget], env());
        assert.equal(result.code, 4, result.out);
        const exists = spawnSync(
            "psql",
            ["-d", "postgres", "-Atc", `SELECT 1 FROM pg_database WHERE datname='${missingTarget}'`],
            {
                env: scriptEnv(),
                encoding: "utf8",
            },
        );
        assert.equal(exists.stdout.trim(), "");
        rmSync(corrupt, { force: true });
    });

    void test("R6: nombre de base invalido sale con 2", () => {
        const file = join(dir, dumps(dir).at(-1) ?? "");
        assert.equal(run(["restore", file, "Bad-Name"], env()).code, 2);
    });

    void test("R6: un fallo a mitad de restauracion no deja tablas parciales y sale con 1", () => {
        const file = join(dir, dumps(dir).at(-1) ?? "");
        const conflicting = `${RESTORE_DB.slice(0, -"_restore_test".length)}_conflict_restore_test`;
        const sql = (query: string) =>
            spawnSync("psql", ["-d", conflicting, "-Atc", query], { env: scriptEnv(), encoding: "utf8" });
        spawnSync("dropdb", ["--if-exists", conflicting], { env: scriptEnv() });
        try {
            assert.equal(spawnSync("createdb", [conflicting], { env: scriptEnv() }).status, 0);
            assert.equal(sql("CREATE VIEW users AS SELECT 1 AS id").status, 0);

            const result = run(["restore", file, conflicting], env());

            assert.equal(result.code, 1, result.out);
            assert.match(result.out, /restore failed/);
            const tables = sql("SELECT count(*) FROM pg_tables WHERE schemaname = 'public'");
            assert.equal(tables.stdout.trim(), "0");
        } finally {
            spawnSync("dropdb", ["--if-exists", conflicting], { env: scriptEnv() });
        }
    });

    void test("R6: si el restore de una base recien creada falla, la base se elimina", () => {
        const file = join(dir, dumps(dir).at(-1) ?? "");
        const created = `${RESTORE_DB.slice(0, -"_restore_test".length)}_created_restore_test`;
        spawnSync("dropdb", ["--if-exists", created], { env: scriptEnv() });
        const fake = join(dir, "bin");
        mkdirSync(fake);
        writeFileSync(
            join(fake, "pg_restore"),
            `#!/bin/sh\ncase "$1" in --list) exec ${realPgRestore()} "$@" ;; *) exit 1 ;; esac\n`,
            {
                mode: 0o755,
            },
        );
        const result = run(["restore", file, created], env({ PATH: `${fake}:${process.env.PATH ?? ""}` }));
        assert.equal(result.code, 1, result.out);
        const exists = spawnSync(
            "psql",
            ["-d", "postgres", "-Atc", `SELECT 1 FROM pg_database WHERE datname='${created}'`],
            {
                env: scriptEnv(),
                encoding: "utf8",
            },
        );
        assert.equal(exists.stdout.trim(), "");
    });
});

function realPgRestore(): string {
    return spawnSync("sh", ["-c", "command -v pg_restore"], { encoding: "utf8" }).stdout.trim();
}
