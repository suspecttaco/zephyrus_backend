import { spawn } from "node:child_process";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const MAX_RUN_MS = 30_000;

export interface RunResult {
    code: number | null;
    stdout: string;
    stderr: string;
}

// El entorno del hijo es limpio; NODE_V8_COVERAGE se reenvia para que c8 fusione su cobertura.
export function childEnvironment(
    env: Record<string, string>,
    parent: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
    const coverage = parent.NODE_V8_COVERAGE;
    return {
        PATH: parent.PATH ?? "",
        ...(coverage === undefined ? {} : { NODE_V8_COVERAGE: coverage }),
        ...env,
    };
}

// Con Redis los contadores sobreviven entre corridas y todas las altas de las pruebas salen de la misma IP.
const NO_IP_LIMITS = {
    REGISTER_RATE_LIMIT_IP_HOUR: "0",
    REGISTER_RATE_LIMIT_IP_DAY: "0",
    INVITATION_RATE_LIMIT_IP_HOUR: "0",
};

export function spawnTs(script: string, args: string[], env: Record<string, string>) {
    const child = spawn(process.execPath, ["--import", "tsx", script, ...args], {
        cwd: root,
        env: childEnvironment({ ...NO_IP_LIMITS, ...env }),
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
    });
    const watchdog = setTimeout(() => {
        child.kill("SIGKILL");
    }, MAX_RUN_MS);
    const exited = new Promise<RunResult>((resolve) => {
        child.on("exit", (code) => {
            clearTimeout(watchdog);
            resolve({ code, stdout, stderr });
        });
    });
    const waitForOutput = async (pattern: RegExp): Promise<RegExpExecArray> => {
        const deadline = Date.now() + MAX_RUN_MS;
        for (;;) {
            const match = pattern.exec(stdout);
            if (match) return match;
            if (Date.now() > deadline || child.exitCode !== null) {
                throw new Error(`process did not print ${String(pattern)}\n${stdout}\n${stderr}`);
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
    };
    return { child, exited, waitForOutput, output: () => stdout, errorOutput: () => stderr };
}

export function runCli(args: string[], env: Record<string, string>): Promise<RunResult> {
    return spawnTs("src/infrastructure/postgres/cli/db.ts", args, env).exited;
}
