import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import type { DataSource } from "typeorm";
import { PersistenceUnavailableError } from "../../src/domain/errors.js";
import { createPersistence } from "../../src/infrastructure/persistence.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { seedDevelopmentData } from "../../src/infrastructure/seed/development-seed.js";
import { seedInputs } from "../support/hasher-support.js";
import { openTestDataSource, resetTables, resolveTestDatabase } from "./postgres-test-support.js";

const root = join(import.meta.dirname, "..", "..");
const APPLICATION_NAME = "zephyrus-api";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

async function connectionsOf(applicationName: string): Promise<number> {
    const rows = await dataSource.query<{ total: string }[]>(
        "SELECT count(*) AS total FROM pg_stat_activity WHERE application_name = $1",
        [applicationName],
    );
    return Number(rows[0].total);
}

async function waitUntil(condition: () => Promise<boolean>): Promise<boolean> {
    for (let attempt = 0; attempt < 80; attempt += 1) {
        if (await condition()) return true;
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return false;
}

void test("el servidor arranca con Postgres, atiende una petición y al recibir SIGTERM cierra el pool y sale con 0", async () => {
    await resetTables(dataSource);
    await seedDevelopmentData({ ...createPostgresRepositories(dataSource), ...seedInputs() });

    const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
        cwd: root,
        env: {
            PATH: process.env.PATH ?? "",
            JWT_SECRET: "lifecycle-jwt-secret-0123456789-abcdefghijk",
            PERSISTENCE_DRIVER: "postgres",
            DATABASE_URL: resolveTestDatabase().url,
            DATABASE_POOL_MAX: "3",
            PORT: "0",
        },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
    });
    const exited = new Promise<number | null>((resolve) => {
        child.on("close", (code) => {
            resolve(code);
        });
    });
    try {
        await exercise(
            child,
            exited,
            () => stdout,
            () => stderr,
        );
    } finally {
        // Un fallo a mitad de camino no debe dejar el hijo vivo con sus tuberias abiertas: colgaria al runner.
        child.kill("SIGKILL");
        child.stdout.destroy();
        child.stderr.destroy();
        await exited;
    }
});

const LISTEN_TIMEOUT_MS = 30_000;

// Espera la linea "listening" sin sondeo fijo; falla en cuanto el hijo sale o se agota el plazo.
function listeningPort(child: ChildProcess, output: () => string, exited: Promise<number | null>): Promise<string> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(new Error(`server did not start in ${String(LISTEN_TIMEOUT_MS)} ms\n${output()}`));
        }, LISTEN_TIMEOUT_MS);
        const check = (): void => {
            const port = /"event":"server_started".*"port":(\d+)/.exec(output())?.[1];
            if (port === undefined) return;
            clearTimeout(timer);
            resolve(port);
        };
        child.stdout?.on("data", check);
        void exited.then((code) => {
            clearTimeout(timer);
            reject(new Error(`server exited with ${String(code)} before listening\n${output()}`));
        });
        check();
    });
}

async function exercise(
    child: ChildProcess,
    exited: Promise<number | null>,
    stdout: () => string,
    stderr: () => string,
): Promise<void> {
    const port = await listeningPort(child, () => `${stdout()}\n${stderr()}`, exited);
    const base = `http://127.0.0.1:${port}/api/v1`;
    const json = { "content-type": "application/json" };
    const credentials = { email: "ciclo@example.com", password: "Clave1234", name: "Ciclo" };
    const registered = await fetch(`${base}/auth/register`, {
        method: "POST",
        headers: json,
        body: JSON.stringify(credentials),
    });
    assert.equal(registered.status, 201);
    const login = await fetch(`${base}/auth/login`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ email: credentials.email, password: credentials.password }),
    });
    const { accessToken } = (await login.json()) as { accessToken: string };
    const response = await fetch(`${base}/accounts`, { headers: { authorization: `Bearer ${accessToken}` } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), []);
    assert.ok((await connectionsOf(APPLICATION_NAME)) >= 1);

    child.kill("SIGTERM");
    assert.equal(await exited, 0);
    assert.ok(await waitUntil(async () => (await connectionsOf(APPLICATION_NAME)) === 0), "pool connections remain");
}

void test("ping responde en Postgres y rechaza con PersistenceUnavailableError tras cerrar; close es idempotente", async () => {
    const persistence = await createPersistence({
        driver: "postgres",
        databaseUrl: resolveTestDatabase().url,
        poolMax: 2,
        connectTimeoutMs: 5000,
        applicationName: "zephyrus-api-ping",
    });
    await persistence.ping();
    await persistence.close();
    await persistence.close();
    await assert.rejects(persistence.ping(), PersistenceUnavailableError);
    assert.ok(await waitUntil(async () => (await connectionsOf("zephyrus-api-ping")) === 0));
});
