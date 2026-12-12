import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parallelGroupProblems } from "./integration-hazards.js";

const ROOT = resolve(fileURLToPath(import.meta.url), "..", "..");
const INTEGRATION_DIR = "tests/integration";
const MAX_DEFAULT_CONCURRENCY = 6;
// Cada proceso abre `poolMax: 5` conexiones y Postgres admite 100 por defecto: K x 5 debe dejar margen.
const MAX_CONNECTIONS_BUDGET = 80;
const POOL_MAX = 5;

export interface Plan {
    parallel: string[];
    serial: string[];
    quiet: string[];
}

export interface Groups {
    serial: Record<string, string>;
    quiet: Record<string, string>;
}

export function defaultConcurrency(env: NodeJS.ProcessEnv = process.env, cpuCount = cpus().length): number {
    const requested = Number(env.TEST_CONCURRENCY);
    const wanted =
        Number.isInteger(requested) && requested > 0
            ? requested
            : Math.min(MAX_DEFAULT_CONCURRENCY, Math.floor(cpuCount / 2));
    return Math.max(1, Math.min(wanted, Math.floor(MAX_CONNECTIONS_BUDGET / POOL_MAX)));
}

// La tanda paralela no debe poder llegar a Redis ni al puerto del entorno aunque un helper lea la variable sin nombrarla.
export function parallelEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const { REDIS_URL: _redis, TEST_REDIS_URL: _testRedis, PORT: _port, ...rest } = env;
    return { ...rest, TEST_DB_PER_FILE: "1" };
}

export function readGroups(root: string): Groups {
    const manifest = JSON.parse(readFileSync(join(root, "tests", "layer-manifest.json"), "utf8")) as {
        integrationSerial?: Record<string, string>;
        integrationQuiet?: Record<string, string>;
    };
    return { serial: manifest.integrationSerial ?? {}, quiet: manifest.integrationQuiet ?? {} };
}

export function validateGroups(files: readonly string[], groups: Groups): string[] {
    const known = new Set(files);
    const problems: string[] = [];
    const named: [string, Record<string, string>][] = [
        ["serial", groups.serial],
        ["quiet", groups.quiet],
    ];
    for (const [name, group] of named) {
        for (const [file, reason] of Object.entries(group)) {
            if (!known.has(file)) problems.push(`${file}: el archivo del grupo ${name} no existe`);
            if (typeof reason !== "string" || reason.trim() === "") {
                problems.push(`${file}: el grupo ${name} exige un motivo`);
            }
        }
    }
    for (const file of Object.keys(groups.serial)) {
        if (file in groups.quiet) problems.push(`${file}: esta a la vez en el grupo serial y en el silencioso`);
    }
    return problems;
}

export function planBatches(files: readonly string[], groups: Groups, only: readonly string[] = []): Plan {
    const selected = only.length === 0 ? [...files] : files.filter((file) => only.some((part) => file.includes(part)));
    return {
        parallel: selected.filter((file) => !(file in groups.serial) && !(file in groups.quiet)),
        serial: selected.filter((file) => file in groups.serial),
        quiet: selected.filter((file) => file in groups.quiet),
    };
}

export function listIntegrationFiles(root: string): string[] {
    return readdirSync(join(root, INTEGRATION_DIR))
        .filter((name) => name.endsWith(".itest.ts"))
        .sort()
        .map((name) => `${INTEGRATION_DIR}/${name}`);
}

function nodeArgs(
    concurrency: number,
    perFile: boolean,
    files: readonly string[],
    report: string | undefined,
): string[] {
    const args = ["--import", "tsx"];
    if (perFile) args.push("--import", "./tests/support/test-database-slot.ts");
    args.push(
        "--import",
        "./tests/support/require-services.ts",
        "--test",
        "--test-timeout=900000",
        `--test-concurrency=${String(concurrency)}`,
    );
    if (report)
        args.push(
            "--test-reporter=spec",
            "--test-reporter-destination=stdout",
            "--test-reporter=junit",
            `--test-reporter-destination=${report}`,
        );
    return [...args, ...files];
}

function batchCommand(label: string, files: readonly string[], concurrency: number, perFile: boolean) {
    const reportDir = process.env.TEST_JUNIT_DIR;
    if (reportDir) mkdirSync(reportDir, { recursive: true });
    const report = reportDir ? join(reportDir, `${label}.xml`) : undefined;
    return {
        args: nodeArgs(concurrency, perFile, files, report),
        env: perFile ? parallelEnv(process.env) : { ...process.env, TEST_DB_PER_FILE: "0" },
    };
}

function announce(label: string, files: readonly string[], concurrency: number): void {
    console.log(`\n==> integracion ${label}: ${String(files.length)} archivos, concurrencia ${String(concurrency)}`);
}

function summarize(label: string, started: number, status: number | null): number {
    console.log(`==> integracion ${label}: ${((Date.now() - started) / 1000).toFixed(1)} s, codigo ${String(status)}`);
    return status ?? 1;
}

function runBatch(label: string, files: readonly string[], concurrency: number, perFile: boolean): Promise<number> {
    if (files.length === 0) return Promise.resolve(0);
    const started = Date.now();
    announce(label, files, concurrency);
    const { args, env } = batchCommand(label, files, concurrency, perFile);
    return new Promise((resolveStatus) => {
        spawn(process.execPath, args, { cwd: ROOT, stdio: "inherit", env }).on("close", (status) => {
            resolveStatus(summarize(label, started, status));
        });
    });
}

// El grupo serial usa la base compartida, Redis y los procesos hijos, que ningun archivo paralelo toca (lo garantiza
// parallelGroupProblems antes de arrancar): corre a la vez que la tanda paralela y su salida se imprime entera al terminar.
function runBatchCaptured(label: string, files: readonly string[]): Promise<number> {
    if (files.length === 0) return Promise.resolve(0);
    const started = Date.now();
    const { args, env } = batchCommand(label, files, 1, false);
    return new Promise((resolveStatus) => {
        const chunks: Buffer[] = [];
        const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
        child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
        child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
        child.on("close", (status) => {
            announce(label, files, 1);
            process.stdout.write(Buffer.concat(chunks));
            resolveStatus(summarize(label, started, status));
        });
    });
}

export async function main(argv: readonly string[], root = ROOT): Promise<number> {
    if (!existsSync(join(root, "tests", "layer-manifest.json")))
        throw new Error("tests/layer-manifest.json is missing");
    const files = listIntegrationFiles(root);
    const groups = readGroups(root);
    const problems = validateGroups(files, groups);
    if (problems.length > 0) {
        for (const problem of problems) console.error(problem);
        return 2;
    }
    const only = argv.filter((argument) => !argument.startsWith("--"));
    const plan = planBatches(files, groups, only);
    if (plan.parallel.length + plan.serial.length + plan.quiet.length === 0) {
        console.error("ningun archivo de integracion coincide con los filtros");
        return 2;
    }
    const collisions = parallelGroupProblems(root, plan.parallel);
    if (collisions.length > 0) {
        console.error(
            "la tanda paralela toca recursos compartidos con el grupo serial; muevelo a integrationSerial o integrationQuiet:",
        );
        for (const collision of collisions) console.error(`  ${collision}`);
        return 2;
    }
    const concurrency = defaultConcurrency();
    let parallelCode: number;
    let serialCode: number;
    if (process.env.TEST_SEQUENTIAL_GROUPS === "1") {
        parallelCode = await runBatch("paralela", plan.parallel, concurrency, true);
        serialCode = await runBatch("serial", plan.serial, 1, false);
    } else {
        const serialRun = runBatchCaptured("serial", plan.serial);
        parallelCode = await runBatch("paralela", plan.parallel, concurrency, true);
        serialCode = await serialRun;
    }
    const quietCode = await runBatch("silenciosa", plan.quiet, 1, false);
    return Math.max(parallelCode, serialCode, quietCode);
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main(process.argv.slice(2));
